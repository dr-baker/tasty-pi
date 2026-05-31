import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { completeSimple } from "@mariozechner/pi-ai";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  truncateTail,
  type ExtensionAPI,
  type TruncationResult,
} from "@mariozechner/pi-coding-agent";
import { Text, type Component, visibleWidth } from "@mariozechner/pi-tui";
import { Type } from "typebox";
import { countPreviewTokens, formatPreviewTokenLabels, sumPreviewTokens } from "../tool-preview/token-counts.ts";
import type { TokenPreviewUsage } from "../tool-preview/types.ts";

const NO_OUTPUT_TEXT = "(no output)";
const SHORT_SCRIPT_WORDS = 80;
const LONG_RENDER_WORDS = 200;
const ARTIFACT_DIR = path.join(homedir(), ".pi", "agent", ".tmp", "execute");
const SUMMARY_MODEL_PROVIDER = "openai-codex";
const SUMMARY_MODEL_ID = "gpt-5.4-mini";

const executeSchema = Type.Object({
  language: Type.Union(
    [Type.Literal("j"), Type.Literal("js"), Type.Literal("python"), Type.Literal("bash")],
    { description: "Runtime for the script: j (J array language), js (Node.js ES module), python (python3), or bash." },
  ),
  code: Type.String({
    description: "Script source to execute. Prefer j for compact array-language work such as numeric, tabular, matrix, list, and text transformations."
  }),
  args: Type.Optional(Type.Array(Type.String(), { description: "Arguments passed to the script after the file path." })),
  stdin: Type.Optional(Type.String({ description: "Optional stdin content for the script." })),
  cwd: Type.Optional(Type.String({ description: "Working directory. Defaults to current Pi cwd." })),
  timeoutMs: Type.Optional(Type.Number({ description: "Timeout in milliseconds (optional, no default timeout)." })),
});

type ExecuteLanguage = "j" | "js" | "python" | "bash";

type ExecuteResult = {
  stdout: string;
  stderr: string;
  outputText: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  truncated: boolean;
  truncation?: TruncationResult;
  scriptFile?: string;
  outputFile?: string;
  summary?: string;
  summaryError?: string;
  resultSummary?: string;
  resultSummaryError?: string;
  tokenUsage?: TokenPreviewUsage;
};

function runtimeFor(language: ExecuteLanguage, file: string): { command: string; args: string[] } {
  switch (language) {
    case "j":
      return { command: "jconsole", args: [file] };
    case "js":
      return { command: "node", args: [file] };
    case "python":
      return { command: "python3", args: [file] };
    case "bash":
      return { command: "bash", args: [file] };
  }
}

function extensionFor(language: ExecuteLanguage): string {
  switch (language) {
    case "j":
      return ".ijs";
    case "js":
      return ".mjs";
    case "python":
      return ".py";
    case "bash":
      return ".sh";
  }
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function formatTokenTail(tokens: TokenPreviewUsage | undefined, theme: { fg: (tone: string, text: string) => string }): string {
  const labels = formatPreviewTokenLabels(tokens);
  if (labels.length === 0) return "";
  const separator = theme.fg("dim", " · ");
  return labels.map((label) => theme.fg(label.tone ?? "text", label.text)).join(separator);
}

function formatTokenSuffix(tokens: TokenPreviewUsage | undefined, theme: { fg: (tone: string, text: string) => string }): string {
  const tail = formatTokenTail(tokens, theme);
  return tail ? `${theme.fg("dim", " · ")}${tail}` : "";
}

class RightJustifiedLine implements Component {
  constructor(private left: string, private right: string) {}

  render(width: number): string[] {
    if (!this.right) return [this.left];
    const gap = width - visibleWidth(this.left) - visibleWidth(this.right);
    if (gap <= 1) return [`${this.left} ${this.right}`];
    return [`${this.left}${" ".repeat(gap)}${this.right}`];
  }

  invalidate(): void {}
}

async function writeArtifact(name: string, content: string): Promise<string> {
  await mkdir(ARTIFACT_DIR, { recursive: true });
  const file = path.join(ARTIFACT_DIR, `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}-${name}`);
  await writeFile(file, content, "utf8");
  return file;
}

async function summarizePreview(params: {
  prompt: string;
  body: string;
  ctx: any;
  signal?: AbortSignal;
}): Promise<{ summary?: string; error?: string }> {
  const model = params.ctx.modelRegistry.find(SUMMARY_MODEL_PROVIDER, SUMMARY_MODEL_ID);
  if (!model) return { error: `summary model not found: ${SUMMARY_MODEL_PROVIDER}/${SUMMARY_MODEL_ID}` };
  const auth = await params.ctx.modelRegistry.getApiKeyAndHeaders(model);
  if (!auth?.ok) return { error: auth?.error ?? "summary auth failed" };
  if (!auth.apiKey) return { error: `summary model has no request token: ${SUMMARY_MODEL_PROVIDER}/${SUMMARY_MODEL_ID}` };

  const response = await completeSimple(
    model,
    {
      systemPrompt: "You write tiny tool preview labels. Always answer with 3-8 plain words and no markdown.",
      messages: [
        {
          role: "user" as const,
          timestamp: Date.now(),
          content: [{ type: "text" as const, text: [params.prompt, "", params.body].join("\n") }],
        },
      ],
    },
    { apiKey: auth.apiKey, headers: auth.headers, reasoning: "minimal", maxTokens: 64, signal: params.signal },
  );

  const summary = response.content
    .filter((c): c is { type: "text"; text: string } => c.type === "text")
    .map((c) => c.text.trim())
    .join(" ")
    .replace(/[\r\n]+/g, " ")
    .trim();
  return summary ? { summary } : { error: "summary response was empty" };
}

function summarizeScript(params: { language: ExecuteLanguage; code: string; ctx: any; signal?: AbortSignal }) {
  return summarizePreview({
    prompt: `Summarize this ${params.language} script for an execute tool call preview:`,
    body: params.code,
    ctx: params.ctx,
    signal: params.signal,
  });
}

function summarizeExecutionResult(params: { language: ExecuteLanguage; output: string; ctx: any; signal?: AbortSignal }) {
  return summarizePreview({
    prompt: `Summarize the result of this ${params.language} execute run for a completed tool preview:`,
    body: params.output,
    ctx: params.ctx,
    signal: params.signal,
  });
}

type ProcessRunResult = {
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
};

type FormattedProcessOutput = {
  text: string;
  truncated: boolean;
  truncation?: TruncationResult;
  outputFile?: string;
};

async function runProcess(params: {
  command: string;
  args: string[];
  stdin?: string;
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<ProcessRunResult> {
  return await new Promise<ProcessRunResult>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const child = spawn(params.command, params.args, {
      cwd: params.cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      params.signal?.removeEventListener("abort", onAbort);
    };

    const finish = (result: ProcessRunResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const onAbort = () => {
      child.kill("SIGTERM");
      fail(new Error("Operation aborted"));
    };

    if (params.timeoutMs !== undefined && params.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, params.timeoutMs);
    }

    if (params.signal?.aborted) {
      onAbort();
    } else {
      params.signal?.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", fail);
    child.on("close", (code, signal) => {
      finish({ stdout, stderr, code, signal, timedOut });
    });

    if (params.stdin !== undefined) child.stdin.end(params.stdin);
    else child.stdin.end();
  });
}

function buildStatusText(result: ProcessRunResult, timeoutMs?: number): string {
  if (result.timedOut) return `Timed out after ${timeoutMs}ms`;
  return `Exit code: ${result.code ?? `signal ${result.signal}`}`;
}

function formatProcessOutput(result: ProcessRunResult, timeoutMs?: number): string {
  return [
    buildStatusText(result, timeoutMs),
    result.stdout ? `\nstdout:\n${result.stdout}` : "",
    result.stderr ? `\nstderr:\n${result.stderr}` : "",
  ].join("") || NO_OUTPUT_TEXT;
}

async function finalizeProcessOutput(fullOutput: string): Promise<FormattedProcessOutput> {
  const truncation = truncateTail(fullOutput, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
  if (!truncation.truncated) {
    return { text: fullOutput || NO_OUTPUT_TEXT, truncated: false };
  }

  const outputFile = await writeArtifact("output.txt", fullOutput);
  const startLine = Math.max(1, truncation.totalLines - truncation.outputLines + 1);
  const endLine = truncation.totalLines;
  let notice: string;

  if (truncation.lastLinePartial) {
    notice = `[Showing last ${formatSize(truncation.outputBytes)} of line ${endLine}. Full output: ${outputFile}]`;
  } else if (truncation.truncatedBy === "lines") {
    notice = `[Showing lines ${startLine}-${endLine} of ${truncation.totalLines}. Full output: ${outputFile}]`;
  } else {
    notice = `[Showing lines ${startLine}-${endLine} of ${truncation.totalLines} (${formatSize(DEFAULT_MAX_BYTES)} limit). Full output: ${outputFile}]`;
  }

  return {
    text: `${truncation.content}\n\n${notice}`,
    truncated: true,
    truncation,
    outputFile,
  };
}

async function runScript(params: {
  language: ExecuteLanguage;
  code: string;
  args?: string[];
  stdin?: string;
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<ExecuteResult> {
  const dir = await mkdtemp(path.join(tmpdir(), "pi-execute-"));
  const file = path.join(dir, `script${extensionFor(params.language)}`);
  await writeFile(file, params.code, "utf8");

  try {
    const runtime = runtimeFor(params.language, file);
    const processResult = await runProcess({
      command: runtime.command,
      args: [...runtime.args, ...(params.args ?? [])],
      stdin: params.stdin,
      cwd: params.cwd,
      timeoutMs: params.timeoutMs,
      signal: params.signal,
    });
    const output = await finalizeProcessOutput(formatProcessOutput(processResult, params.timeoutMs));

    return {
      stdout: truncateTail(processResult.stdout, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES }).content,
      stderr: truncateTail(processResult.stderr, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES }).content,
      outputText: output.text,
      code: processResult.code,
      signal: processResult.signal,
      timedOut: processResult.timedOut,
      truncated: output.truncated,
      truncation: output.truncation,
      outputFile: output.outputFile,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export default function (pi: ExtensionAPI) {
  pi.on("session_start", () => {
    pi.setActiveTools(pi.getActiveTools().filter((toolName) => toolName !== "bash"));
  });

  pi.registerTool({
    name: "execute",
    label: "execute",
    description:
      `Execute a short script from direct source without shell heredocs or temporary-file boilerplate. Supports j (J array language), js (Node.js), python, and bash. Output is truncated to last ${DEFAULT_MAX_LINES} lines or ${formatSize(DEFAULT_MAX_BYTES)} (whichever is hit first). If truncated, full output is saved to a temp file.`,
    promptSnippet: "Run short j/python/js/bash scripts directly without writing temp files or bash heredocs",
    promptGuidelines: [
      "Use execute for one-off scripts that would otherwise be pasted into bash as Python/Node heredocs.",
      "Prefer execute with language=j for problems well expressed with an array language: numeric, tabular, matrix, list, and compact text transformations.",
      "Use bash for ordinary shell commands; use execute when the main payload is script source.",
    ],
    parameters: executeSchema,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const [result, summaryResult] = await Promise.all([
        runScript({
          language: params.language,
          code: params.code,
          args: params.args,
          stdin: params.stdin,
          cwd: params.cwd ? path.resolve(ctx.cwd, params.cwd) : ctx.cwd,
          timeoutMs: params.timeoutMs,
          signal,
        }),
        summarizeScript({ language: params.language, code: params.code, ctx, signal }).catch((error) => ({
          summary: undefined,
          error: error instanceof Error ? error.message : String(error),
        })),
      ]);

      if (wordCount(params.code) > SHORT_SCRIPT_WORDS) {
        result.scriptFile = await writeArtifact(`script${extensionFor(params.language)}`, params.code);
      }

      let output = result.outputText;

      if (result.scriptFile) {
        output += `\n\nScript available here: ${result.scriptFile}`;
      }

      const resultSummary = await summarizeExecutionResult({ language: params.language, output, ctx, signal }).catch((error) => ({
        summary: undefined,
        error: error instanceof Error ? error.message : String(error),
      }));

      if (!result.outputFile && wordCount(output) > LONG_RENDER_WORDS) {
        result.outputFile = await writeArtifact("output.txt", output);
      }
      result.summary = summaryResult.summary;
      result.summaryError = summaryResult.error;
      result.resultSummary = resultSummary.summary;
      result.resultSummaryError = resultSummary.error;
      result.tokenUsage = {
        writeTokens: sumPreviewTokens([params.code, ...(params.args ?? []), params.stdin]),
        readTokens: countPreviewTokens(output),
      };

      return {
        content: [{ type: "text", text: output }],
        details: result,
        isError: result.timedOut || (result.code !== 0 && result.code !== null),
      };
    },
    renderResult(result, { expanded, isPartial }, theme) {
      if (isPartial) return new Text(theme.fg("warning", "Running…"), 0, 0);
      const details = result.details as ExecuteResult | undefined;
      const status = details?.timedOut
        ? "Timed out"
        : details?.code === 0
          ? "Completed"
          : details?.code === null
            ? `Signal ${details?.signal ?? "unknown"}`
            : `Exit ${details?.code}`;
      const summary = details?.resultSummary ? `: ${details.resultSummary}` : "";
      const tokenTail = formatTokenTail(details?.tokenUsage, theme);
      const tokenSuffix = tokenTail ? `${theme.fg("dim", " · ")}${tokenTail}` : "";
      if (!expanded) {
        return new RightJustifiedLine(theme.fg(details?.code === 0 ? "success" : "warning", `${status}${summary}`), tokenTail);
      }
      if (details?.outputFile) {
        const lines = [`${status}${summary}${tokenSuffix}`, `Full output: ${details.outputFile}`];
        if (details.scriptFile) lines.push(`Script: ${details.scriptFile}`);
        if (details.summaryError) lines.push(`Code summary unavailable: ${details.summaryError}`);
        if (details.resultSummaryError) lines.push(`Result summary unavailable: ${details.resultSummaryError}`);
        return new Text(lines.join("\n"), 0, 0);
      }
      const text = Array.isArray(result.content)
        ? result.content.map((part: any) => (part?.type === "text" ? part.text : "")).join("\n")
        : "";
      const summaryError = [
        details?.summaryError ? `Code summary unavailable: ${details.summaryError}` : undefined,
        details?.resultSummaryError ? `Result summary unavailable: ${details.resultSummaryError}` : undefined,
      ].filter(Boolean).join("\n");
      return new Text((text || `${status}${summary}`) + (summaryError ? `\n${summaryError}` : "") + tokenSuffix, 0, 0);
    },
  });
}
