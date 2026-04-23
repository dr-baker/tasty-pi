/**
 * rg-backed grep override for Pi.
 *
 * This registers a tool named `grep`, so it overrides Pi's built-in grep.
 */

import { createInterface } from "node:readline";
import { Text } from "@mariozechner/pi-tui";
import { Type } from "typebox";
import { spawn } from "child_process";
import { mkdtemp, writeFile, readFile } from "fs/promises";
import { existsSync, statSync } from "fs";
import path from "path";
import { tmpdir } from "os";
import { join } from "path";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import {
	DEFAULT_MAX_BYTES,
	formatSize,
	truncateHead,
	truncateLine,
	withFileMutationQueue,
} from "@mariozechner/pi-coding-agent";

const GREP_MAX_LINE_LENGTH = 500;
const DEFAULT_LIMIT = 100;

const grepSchema = Type.Object({
	pattern: Type.String({ description: "Search pattern (regex or literal string)" }),
	path: Type.Optional(Type.String({ description: "Directory or file to search (default: current directory)" })),
	glob: Type.Optional(Type.String({ description: "Filter files by glob pattern, e.g. '*.ts' or '**/*.spec.ts'" })),
	ignoreCase: Type.Optional(Type.Boolean({ description: "Case-insensitive search (default: false)" })),
	literal: Type.Optional(Type.Boolean({ description: "Treat pattern as literal string instead of regex (default: false)" })),
	context: Type.Optional(Type.Number({ description: "Number of lines to show before and after each match (default: 0)" })),
	limit: Type.Optional(Type.Number({ description: "Maximum number of matches to return (default: 100)" })),
});

type GrepDetails = {
	pattern: string;
	path?: string;
	glob?: string;
	matchCount: number;
	truncation?: ReturnType<typeof truncateHead>;
	fullOutputPath?: string;
	matchLimitReached?: number;
	linesTruncated?: boolean;
};

function resolveToCwd(searchDir: string, cwd: string): string {
	return path.isAbsolute(searchDir) ? searchDir : path.resolve(cwd, searchDir);
}

function toPosixPath(value: string): string {
	return value.split(path.sep).join("/");
}

function shortenPathForUi(p: string): string {
	return p === "." ? p : p.length > 42 ? `…${p.slice(-39)}` : p;
}

function truncateInline(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	if (maxChars <= 3) return text.slice(0, maxChars);
	return `${text.slice(0, Math.max(1, maxChars - 3))}...`;
}

function pluralize(count: number, singular: string): string {
	return count === 1 ? singular : `${singular}s`;
}

function normalizeText(text: string): string {
	return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function stripTrailingNoticeBlock(text: string): string {
	return normalizeText(text).replace(/\n+$/, "").replace(/\n\n\[[^\n]+\]$/, "");
}

function countMatches(text: string, matcher: RegExp): number {
	return normalizeText(text)
		.split("\n")
		.filter((line) => matcher.test(line)).length;
}

function countUniqueGrepFiles(text: string): number {
	const files = new Set<string>();
	for (const line of normalizeText(text).split("\n")) {
		const match = line.match(/^([^:]+):\d+:/);
		if (match?.[1]) files.add(match[1]);
	}
	return files.size;
}

function formatCall(args: any, theme: any): Text {
	const pattern = truncateInline(String(args?.pattern ?? ""), 30);
	const pathLabel = truncateInline(shortenPathForUi(String(args?.path || ".")), 24);
	const text = [
		theme.fg("toolTitle", theme.bold("grep")),
		theme.fg("accent", `/${pattern}/`),
		theme.fg("toolOutput", ` in ${pathLabel}`),
	].join(" ");

	const meta: string[] = [];
	if (args?.glob) meta.push(`glob ${truncateInline(String(args.glob), 16)}`);
	if (args?.limit !== undefined) meta.push(`limit ${args.limit}`);

	return new Text(meta.length > 0 ? `${text} ${theme.fg("muted", `(${meta.join(", ")})`)}` : text, 0, 0);
}

function formatResult(result: { content?: Array<{ type: string; text?: string }>; details?: GrepDetails }, options: any, theme: any, context: { isError?: boolean }): Text {
	const content = result.content?.[0];
	const output = content?.type === "text" ? content.text?.trim() ?? "" : "";
	const details = result.details;
	const isError = Boolean(context?.isError);
	const cleanText = stripTrailingNoticeBlock(output);
	const matchCount = details?.matchCount ?? countMatches(cleanText, /:\d+:/);
	const fileCount = matchCount > 0 ? countUniqueGrepFiles(cleanText) : 0;

	const statusTone = isError ? "error" : "success";
	const statusIcon = isError ? "✕" : "✓";
	const statusText = isError ? "grep failed" : output.includes("No matches found") ? "no matches" : `${matchCount} ${pluralize(matchCount, "match")}`;

	const parts: string[] = [
		theme.fg(statusTone, theme.bold(statusIcon)),
		theme.fg(statusTone, statusText),
	];

	if (!isError && fileCount > 0 && !output.includes("No matches found")) {
		parts.push(theme.fg("muted", `${fileCount} ${pluralize(fileCount, "file")}`));
	}
	if (details?.matchLimitReached) {
		parts.push(theme.fg("warning", `${details.matchLimitReached} match limit`));
	}
	if (details?.truncation?.truncated) {
		parts.push(theme.fg("warning", `${formatSize(details.truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`));
	}
	if (details?.linesTruncated) {
		parts.push(theme.fg("warning", "some lines shortened"));
	}

	let text = parts.join(theme.fg("dim", " · "));
	if (options?.expanded && output && !output.includes("No matches found")) {
		const lines = cleanText.split("\n");
		if (lines.length > 0) {
			text += `\n${lines.map((line) => theme.fg("toolOutput", line)).join("\n")}`;
		}
	}

	return new Text(text, 0, 0);
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "grep",
		label: "grep",
		description: `Search file contents with ripgrep. Overrides Pi's built-in grep. Output is truncated to ${DEFAULT_LIMIT} matches or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first). Long lines are truncated to ${GREP_MAX_LINE_LENGTH} chars.`,
		promptSnippet: "Search file contents for patterns with ripgrep (respects .gitignore)",
		parameters: grepSchema,

		async execute(_toolCallId, { pattern, path: searchDir, glob, ignoreCase, literal, context, limit }, signal) {
			return new Promise((resolve, reject) => {
				if (signal?.aborted) {
					reject(new Error("Operation aborted"));
					return;
				}

				let aborted = false;
				const onAbort = () => {
					aborted = true;
					reject(new Error("Operation aborted"));
				};
				signal?.addEventListener("abort", onAbort, { once: true });

				(async () => {
					try {
						const searchPath = resolveToCwd(searchDir || ".", process.cwd());
						if (!existsSync(searchPath)) {
							reject(new Error(`Path not found: ${searchPath}`));
							return;
						}

						const isDirectory = statSync(searchPath).isDirectory();
						const effectiveLimit = Math.max(1, limit ?? DEFAULT_LIMIT);
						const args = ["--json", "--line-number", "--color=never", "--hidden"];
						if (ignoreCase) args.push("--ignore-case");
						if (literal) args.push("--fixed-strings");
						if (glob) args.push("--glob", glob);
						args.push(pattern, searchPath);

						const child = spawn("rg", args, { stdio: ["ignore", "pipe", "pipe"] });
						const rl = createInterface({ input: child.stdout! });

						let stderr = "";
						let matchCount = 0;
						let matchLimitReached = false;
						let linesTruncated = false;
						let killedDueToLimit = false;
						const matches: Array<{ filePath: string; lineNumber: number }> = [];
						const fileCache = new Map<string, string[]>();

						const cleanup = () => {
							rl.close();
							signal?.removeEventListener("abort", onAbort);
						};

						const stopChild = (dueToLimit = false) => {
							if (!child.killed) {
								killedDueToLimit = dueToLimit;
								child.kill();
							}
						};

						const getFileLines = async (filePath: string): Promise<string[]> => {
							const cached = fileCache.get(filePath);
							if (cached) return cached;
							try {
								const content = await readFile(filePath, "utf-8");
								const lines = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
								fileCache.set(filePath, lines);
								return lines;
							} catch {
								fileCache.set(filePath, []);
								return [];
							}
						};

						const formatPath = (filePath: string): string => {
							if (isDirectory) {
								const relative = path.relative(searchPath, filePath);
								if (relative && !relative.startsWith("..")) return toPosixPath(relative);
							}
							return toPosixPath(path.basename(filePath));
						};

						const formatBlock = async (filePath: string, lineNumber: number): Promise<string[]> => {
							const relativePath = formatPath(filePath);
							const lines = await getFileLines(filePath);
							if (!lines.length) return [`${relativePath}:${lineNumber}: (unable to read file)`];

							const block: string[] = [];
							const contextValue = context && context > 0 ? context : 0;
							const start = contextValue > 0 ? Math.max(1, lineNumber - contextValue) : lineNumber;
							const end = contextValue > 0 ? Math.min(lines.length, lineNumber + contextValue) : lineNumber;

							for (let current = start; current <= end; current++) {
								const lineText = lines[current - 1] ?? "";
								const sanitized = lineText.replace(/\r/g, "");
								const { text: truncatedText, wasTruncated } = truncateLine(sanitized, GREP_MAX_LINE_LENGTH);
								if (wasTruncated) linesTruncated = true;
								if (current === lineNumber) block.push(`${relativePath}:${current}: ${truncatedText}`);
								else block.push(`${relativePath}-${current}- ${truncatedText}`);
							}

							return block;
						};

						rl.on("line", (line) => {
							if (!line.trim() || matchCount >= effectiveLimit) return;
							let event: any;
							try {
								event = JSON.parse(line);
							} catch {
								return;
							}
							if (event.type === "match") {
								matchCount++;
								const filePath = event.data?.path?.text;
								const lineNumber = event.data?.line_number;
								if (filePath && typeof lineNumber === "number") matches.push({ filePath, lineNumber });
								if (matchCount >= effectiveLimit) {
									matchLimitReached = true;
									stopChild(true);
								}
							}
						});

						child.stderr?.on("data", (chunk) => {
							stderr += chunk.toString();
						});

						child.on("error", (error) => {
							cleanup();
							reject(new Error(`Failed to run ripgrep: ${error.message}`));
						});

						child.on("close", async (code) => {
							try {
								cleanup();
								if (aborted) {
									reject(new Error("Operation aborted"));
									return;
								}
								if (!killedDueToLimit && code !== 0 && code !== 1) {
									const errorMsg = stderr.trim() || `ripgrep exited with code ${code}`;
									reject(new Error(errorMsg));
									return;
								}

								if (matchCount === 0) {
									resolve({ content: [{ type: "text", text: "No matches found" }], details: undefined });
									return;
								}

								const outputLines: string[] = [];
								for (const match of matches) {
									const block = await formatBlock(match.filePath, match.lineNumber);
									outputLines.push(...block);
								}

								const rawOutput = outputLines.join("\n");
								const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });
								let output = truncation.content;
								const details: GrepDetails = {
									pattern,
									path: searchDir,
									glob,
									matchCount,
								};

								const notices: string[] = [];
								if (matchLimitReached) {
									notices.push(`${effectiveLimit} matches limit reached. Use limit=${effectiveLimit * 2} for more, or refine pattern`);
									details.matchLimitReached = effectiveLimit;
								}
								if (truncation.truncated) {
									notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
									details.truncation = truncation;
								}
								if (linesTruncated) {
									notices.push(`Some lines truncated to ${GREP_MAX_LINE_LENGTH} chars. Use read tool to see full lines`);
									details.linesTruncated = true;
								}

								if (truncation.truncated) {
									const tempDir = await mkdtemp(join(tmpdir(), "pi-grep-"));
									const tempFile = join(tempDir, "output.txt");
									await withFileMutationQueue(tempFile, async () => {
										await writeFile(tempFile, rawOutput, "utf8");
									});
									details.fullOutputPath = tempFile;
									notices.push(`Full output saved to: ${tempFile}`);
								}

								if (notices.length > 0) {
									output += `\n\n[${notices.join(". ")}]`;
								}

								resolve({
									content: [{ type: "text", text: output }],
									details,
								});
							} catch (error) {
								reject(error);
							}
						});
					} catch (error: any) {
						signal?.removeEventListener("abort", onAbort);
						reject(error);
					}
				})();
			});
		},

		renderCall(args, theme) {
			return formatCall(args, theme);
		},

		renderResult(result, options, theme, context) {
			return formatResult(result, options, theme, context);
		},
	});
}
