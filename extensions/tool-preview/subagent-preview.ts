import { homedir } from "node:os";
import { ToolExecutionComponent } from "@mariozechner/pi-coding-agent";
import { Text } from "@mariozechner/pi-tui";
import { ToolPreviewConfigStore } from "./config.ts";
import { formatCall, formatResult, summarizeNormalizedResult } from "./format.ts";
import { normalizeText, splitLines, truncateInline } from "./preview.ts";
import type { NormalizedCall, NormalizedToolResult, SummaryToken, ToolPreviewSettings, ToolStatus } from "./types.ts";

type SubagentMode = "single" | "parallel" | "chain";

type SubagentResult = {
	agent?: string;
	agentSource?: string;
	task?: string;
	exitCode?: number;
	messages?: Array<{ role?: string; content?: Array<{ type?: string; text?: string; name?: string; arguments?: Record<string, unknown> }> }>;
	toolCalls?: Array<{ text?: string; expandedText?: string }>;
	stderr?: string;
	usage?: {
		input?: number;
		output?: number;
		cacheRead?: number;
		cacheWrite?: number;
		cost?: number;
		turns?: number;
	};
	model?: string;
	stopReason?: string;
	errorMessage?: string;
	finalOutput?: string;
	truncation?: { text?: string };
	step?: number;
};

type SubagentDetails = {
	mode?: SubagentMode;
	agentScope?: string;
	results?: SubagentResult[];
};

type PatchState = {
	configStore: ToolPreviewConfigStore;
	originalGetCallRenderer: (...args: any[]) => any;
	originalGetResultRenderer: (...args: any[]) => any;
};

type DisplayItem = { type: "text"; text: string } | { type: "toolCall"; name: string; args: Record<string, unknown> };

const PATCH_STATE_KEY = Symbol.for("tasty-pi.tool-preview.subagent-patch");
const SUBAGENT_DEFAULT_SETTINGS: Partial<ToolPreviewSettings> = {
	direction: "tail",
};

function getPatchStateStore() {
	return globalThis as typeof globalThis & { [PATCH_STATE_KEY]?: PatchState };
}

function getSettings(configStore: ToolPreviewConfigStore) {
	return configStore.getToolSettings("subagent", SUBAGENT_DEFAULT_SETTINGS);
}

function truncateLine(text: string, maxChars: number): string {
	if (maxChars <= 0 || text.length <= maxChars) return text;
	if (maxChars <= 3) return text.slice(0, maxChars);
	return `${text.slice(0, Math.max(1, maxChars - 3))}...`;
}

function trimText(text: string | undefined | null): string {
	return normalizeText(text).replace(/^\n+|\n+$/g, "");
}

function getTextComponent(component: unknown) {
	return component instanceof Text ? component : new Text("", 0, 0);
}

function isSubagentMode(value: unknown): value is SubagentMode {
	return value === "single" || value === "parallel" || value === "chain";
}

function getSubagentDetails(details: unknown): SubagentDetails | undefined {
	if (!details || typeof details !== "object") return undefined;
	const candidate = details as SubagentDetails;
	if (!isSubagentMode(candidate.mode)) return undefined;
	if (!Array.isArray(candidate.results)) return undefined;
	return candidate;
}

function getDisplayItems(messages: SubagentResult["messages"]): DisplayItem[] {
	if (!Array.isArray(messages)) return [];

	const items: DisplayItem[] = [];
	for (const message of messages) {
		if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;

		for (const part of message.content) {
			if (part?.type === "text" && typeof part.text === "string") {
				items.push({ type: "text", text: part.text });
			} else if (part?.type === "toolCall" && part.name) {
				items.push({
					type: "toolCall",
					name: part.name,
					args: typeof part.arguments === "object" && part.arguments ? part.arguments : {},
				});
			}
		}
	}

	return items;
}

function getFinalOutput(messages: SubagentResult["messages"]): string {
	if (!Array.isArray(messages)) return "";

	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;

		for (const part of message.content) {
			if (part?.type === "text" && typeof part.text === "string") return trimText(part.text);
		}
	}

	return "";
}

function shortenPath(pathLike: string): string {
	const home = homedir();
	return pathLike.startsWith(home) ? `~${pathLike.slice(home.length)}` : pathLike;
}

function formatInnerToolCall(toolName: string, args: Record<string, unknown>, maxChars: number): string {
	switch (toolName) {
		case "bash": {
			const command = typeof args.command === "string" ? args.command : "...";
			return `$ ${truncateInline(command, maxChars)}`;
		}
		case "read": {
			const path = shortenPath(typeof args.path === "string" ? args.path : "...");
			const meta: string[] = [];
			if (typeof args.offset === "number") meta.push(`offset ${args.offset}`);
			if (typeof args.limit === "number") meta.push(`limit ${args.limit}`);
			return truncateLine(`read ${path}${meta.length ? ` (${meta.join(", ")})` : ""}`, maxChars);
		}
		case "write": {
			const path = shortenPath(typeof args.path === "string" ? args.path : "...");
			return truncateLine(`write ${path}`, maxChars);
		}
		case "edit": {
			const path = shortenPath(typeof args.path === "string" ? args.path : "...");
			const edits = Array.isArray(args.edits) ? args.edits.length : undefined;
			return truncateLine(`edit ${path}${typeof edits === "number" ? ` (${edits} block${edits === 1 ? "" : "s"})` : ""}`, maxChars);
		}
		case "find": {
			const pattern = typeof args.pattern === "string" ? args.pattern : "*";
			const path = shortenPath(typeof args.path === "string" ? args.path : ".");
			return truncateLine(`find ${pattern} in ${path}`, maxChars);
		}
		case "grep":
		case "rg": {
			const pattern = typeof args.pattern === "string" ? args.pattern : "";
			const path = shortenPath(typeof args.path === "string" ? args.path : ".");
			return truncateLine(`${toolName} /${pattern}/ in ${path}`, maxChars);
		}
		case "ls": {
			const path = shortenPath(typeof args.path === "string" ? args.path : ".");
			return truncateLine(`ls ${path}`, maxChars);
		}
		default: {
			const serialized = (() => {
				try {
					return JSON.stringify(args);
				} catch {
					return "{}";
				}
			})();
			return truncateLine(`${toolName} ${serialized}`, maxChars);
		}
	}
}

function getResultState(result: SubagentResult): "running" | "success" | "error" {
	if (result.exitCode === -1) return "running";
	if (result.stopReason === "error" || result.stopReason === "aborted") return "error";
	if (typeof result.exitCode === "number" && result.exitCode !== 0) return "error";
	return "success";
}

function buildTextLines(text: string, settings: ToolPreviewSettings): string[] {
	return splitLines(trimText(text)).map((line) => truncateLine(line, settings.commandMaxChars));
}

function buildDisplayLines(result: SubagentResult, settings: ToolPreviewSettings): string[] {
	const directOutput = trimText(result.truncation?.text || result.finalOutput || "");
	if (directOutput) return buildTextLines(directOutput, settings);

	const items = getDisplayItems(result.messages);
	const lines: string[] = [];

	for (const item of items) {
		if (item.type === "toolCall") {
			lines.push(`→ ${formatInnerToolCall(item.name, item.args, settings.commandMaxChars)}`);
			continue;
		}

		lines.push(...buildTextLines(item.text, settings));
	}

	if (lines.length > 0) return lines;

	const fallback = result.errorMessage || result.stderr || getFinalOutput(result.messages) || (getResultState(result) === "running" ? "(running...)" : "(no output)");
	return buildTextLines(fallback, settings);
}

function buildSinglePreview(result: SubagentResult | undefined, settings: ToolPreviewSettings): string {
	if (!result) return "";
	return buildDisplayLines(result, settings).join("\n");
}

function buildGroupedPreview(mode: Exclude<SubagentMode, "single">, results: SubagentResult[], settings: ToolPreviewSettings): string {
	const lines: string[] = [];

	for (let index = 0; index < results.length; index += 1) {
		const result = results[index];
		const state = getResultState(result);
		const statusLabel = state === "running" ? "running" : state === "error" ? "failed" : "done";
		const title = mode === "chain" ? `Step ${result.step ?? index + 1} · ${result.agent ?? `agent ${index + 1}`}` : `${result.agent ?? `agent ${index + 1}`}`;
		const prompt = compactPrompt(result.task, settings.commandMaxChars);
		lines.push(`${title} (${statusLabel})${prompt ? ` — ${prompt}` : ""}`);
		for (const line of buildDisplayLines(result, settings)) {
			lines.push(`  ${line}`);
		}
	}

	return lines.join("\n");
}

function countStates(results: SubagentResult[]) {
	let running = 0;
	let success = 0;
	let failed = 0;

	for (const result of results) {
		switch (getResultState(result)) {
			case "running":
				running += 1;
				break;
			case "error":
				failed += 1;
				break;
			default:
				success += 1;
		}
	}

	return { running, success, failed };
}

function formatCount(value: number): string {
	if (!Number.isFinite(value) || value <= 0) return "0";
	return value < 1000 ? `${value}` : `${(value / 1000).toFixed(1)}k`;
}

function countToolCallsFromMessages(messages: SubagentResult["messages"]): number {
	if (!Array.isArray(messages)) return 0;
	let count = 0;
	for (const message of messages) {
		if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;
		for (const part of message.content) {
			if (part?.type === "toolCall") count += 1;
		}
	}
	return count;
}

function countToolCalls(result: SubagentResult): number {
	if (Array.isArray(result.toolCalls)) return result.toolCalls.length;
	return countToolCallsFromMessages(result.messages);
}

function compactPrompt(text: string | undefined, maxChars: number): string | undefined {
	const lines = splitLines(trimText(text ?? "")).map((line) => line.trim()).filter(Boolean);
	if (lines.length === 0) return undefined;
	const first = lines[0];
	const last = lines.length > 1 ? lines[lines.length - 1] : undefined;
	const joined = last && last !== first ? `${first} … ${last}` : first;
	return truncateInline(joined, maxChars);
}

function summarizeUsage(results: SubagentResult[]): SummaryToken[] {
	const totals = results.reduce(
		(acc, result) => {
			acc.turns += result.usage?.turns ?? 0;
			acc.tools += countToolCalls(result);
			acc.input += result.usage?.input ?? 0;
			acc.output += result.usage?.output ?? 0;
			acc.cacheRead += result.usage?.cacheRead ?? 0;
			acc.cacheWrite += result.usage?.cacheWrite ?? 0;
			acc.cost += result.usage?.cost ?? 0;
			return acc;
		},
		{ turns: 0, tools: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
	);

	const labels: SummaryToken[] = [];
	if (totals.turns > 0) labels.push({ text: `${totals.turns} turn${totals.turns === 1 ? "" : "s"}`, tone: "muted" });
	if (totals.tools > 0) labels.push({ text: `${totals.tools} tool${totals.tools === 1 ? "" : "s"}`, tone: "muted" });
	if (totals.input > 0) labels.push({ text: `↑${formatCount(totals.input)}`, tone: "muted" });
	if (totals.output > 0) labels.push({ text: `↓${formatCount(totals.output)}`, tone: "muted" });
	const cache = totals.cacheRead + totals.cacheWrite;
	if (cache > 0) labels.push({ text: `↻${formatCount(cache)}`, tone: "muted" });
	if (totals.cost > 0) labels.push({ text: `$${totals.cost.toFixed(3)}`, tone: "muted" });
	return labels;
}

function summarizeSubagentCall(args: any): NormalizedCall {
	const scope = typeof args?.agentScope === "string" ? args.agentScope : "user";

	if (Array.isArray(args?.chain) && args.chain.length > 0) {
		const agents = args.chain
			.map((step: any) => Array.isArray(step?.parallel) ? step.parallel.map((task: any) => task?.agent).filter(Boolean).join("+") : step?.agent)
			.filter(Boolean);
		const firstPrompt = compactPrompt(args.chain.find((step: any) => typeof step?.task === "string")?.task, 48);
		return {
			primary: agents.length ? `chain ${agents.join(" → ")}` : "chain",
			meta: [`${args.chain.length} step${args.chain.length === 1 ? "" : "s"}`, scope, ...(firstPrompt ? [firstPrompt] : [])],
		};
	}

	if (Array.isArray(args?.tasks) && args.tasks.length > 0) {
		const agents = args.tasks.map((task: any) => task?.agent).filter(Boolean);
		const firstPrompt = compactPrompt(args.tasks.find((task: any) => typeof task?.task === "string")?.task, 48);
		return {
			primary: agents.length ? `parallel ${agents.join(", ")}` : "parallel",
			meta: [`${args.tasks.length} task${args.tasks.length === 1 ? "" : "s"}`, scope, ...(firstPrompt ? [firstPrompt] : [])],
		};
	}

	const agent = typeof args?.agent === "string" ? args.agent : "subagent";
	const prompt = compactPrompt(typeof args?.task === "string" ? args.task : "", 80);
	return {
		primary: prompt ? `${agent} — ${prompt}` : agent,
		meta: [scope],
	};
}

function summarizeSubagentResult(
	result: { content?: Array<{ type?: string; text?: string }>; details?: unknown },
	status: ToolStatus,
	settings: ToolPreviewSettings,
): NormalizedToolResult {
	const details = getSubagentDetails(result.details);
	const fallbackText = trimText(
		Array.isArray(result.content)
			? result.content
					.filter((part) => part?.type === "text" && typeof part.text === "string")
					.map((part) => part.text)
					.join("\n\n")
			: "",
	);

	if (!details || !details.results || details.results.length === 0) {
		return {
			status,
			primaryLabel: status === "error" ? "subagent failed" : status === "partial" ? "subagent running" : "subagent finished",
			secondaryLabels: [],
			text: fallbackText,
			previewDirection: settings.direction,
		};
	}

	const results = details.results;
	const counts = countStates(results);
	const usage = summarizeUsage(results);
	const effectiveStatus: ToolStatus =
		status === "partial" || counts.running > 0 ? "partial" : status === "error" || counts.failed > 0 ? "error" : "success";

	if (details.mode === "single") {
		const single = results[0];
		const prompt = compactPrompt(single?.task, settings.commandMaxChars);
		return {
			status: effectiveStatus,
			primaryLabel:
				effectiveStatus === "partial"
					? `${single?.agent ?? "subagent"} running`
					: effectiveStatus === "error"
						? `${single?.agent ?? "subagent"} failed`
						: `${single?.agent ?? "subagent"} finished`,
			secondaryLabels: [...usage, ...(prompt ? [{ text: prompt, tone: "dim" as const }] : [])],
			text: buildSinglePreview(single, settings) || fallbackText,
			previewDirection: settings.direction,
		};
	}

	if (details.mode === "chain") {
		return {
			status: effectiveStatus,
			primaryLabel:
				effectiveStatus === "partial"
					? `${counts.success + counts.failed}/${results.length} steps`
					: `${counts.success}/${results.length} steps`,
			secondaryLabels: [{ text: "chain", tone: "accent" }, ...usage],
			text: buildGroupedPreview("chain", results, settings) || fallbackText,
			previewDirection: settings.direction,
		};
	}

	return {
		status: effectiveStatus,
		primaryLabel:
			effectiveStatus === "partial"
				? `${counts.success + counts.failed}/${results.length} done`
				: `${counts.success}/${results.length} tasks`,
		secondaryLabels: [
			{ text: "parallel", tone: "accent" },
			...(counts.failed > 0 ? [{ text: `${counts.failed} failed`, tone: "warning" as const }] : []),
			...usage,
		],
		text: buildGroupedPreview("parallel", results, settings) || fallbackText,
		previewDirection: settings.direction,
	};
}

function createSubagentCallRenderer(configStore: ToolPreviewConfigStore) {
	return (args: any, theme: any, context: any) => {
		const settings = getSettings(configStore);
		const text = getTextComponent(context.lastComponent);
		text.setText(formatCall(summarizeSubagentCall(args), settings, theme, "subagent"));
		return text;
	};
}

function createSubagentResultRenderer(configStore: ToolPreviewConfigStore) {
	return (result: any, options: { expanded: boolean; isPartial: boolean }, theme: any, context: any) => {
		const settings = getSettings(configStore);
		const text = getTextComponent(context.lastComponent);
		const normalized = summarizeSubagentResult(result, options.isPartial ? "partial" : context.isError ? "error" : "success", settings);
		const summary = summarizeNormalizedResult(normalized, settings, options.expanded);
		text.setText(formatResult(summary, theme));
		return text;
	};
}

export function installSubagentToolPreviewPatch(configStore: ToolPreviewConfigStore) {
	const patchStore = getPatchStateStore();
	if (patchStore[PATCH_STATE_KEY]) {
		patchStore[PATCH_STATE_KEY]!.configStore = configStore;
		return;
	}

	const prototype = ToolExecutionComponent.prototype as any;

	const state: PatchState = {
		configStore,
		originalGetCallRenderer: prototype.getCallRenderer,
		originalGetResultRenderer: prototype.getResultRenderer,
	};

	prototype.getCallRenderer = function (...args: any[]) {
		const original = state.originalGetCallRenderer.apply(this, args);
		return (this as any)?.toolName === "subagent" ? createSubagentCallRenderer(state.configStore) : original;
	};

	prototype.getResultRenderer = function (...args: any[]) {
		const original = state.originalGetResultRenderer.apply(this, args);
		return (this as any)?.toolName === "subagent" ? createSubagentResultRenderer(state.configStore) : original;
	};

	patchStore[PATCH_STATE_KEY] = state;
}
