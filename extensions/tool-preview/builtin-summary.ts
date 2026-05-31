import type { AgentToolResult } from "@mariozechner/pi-coding-agent";
import type { BuiltinToolName, NormalizedCall, NormalizedToolResult, ToolStatus } from "./types.ts";
import {
	byteCount,
	countLines,
	countLsKinds,
	countMatches,
	countUniqueGrepFiles,
	lastNonEmptyLine,
	pluralize,
	stripTrailingNoticeBlock,
	truncateInline,
} from "./preview.ts";
import { countPreviewTokens, sumPreviewTokens } from "./token-counts.ts";

function parseExitCode(text: string): number | undefined {
	const match = text.match(/(?:Command exited with code|exit code:)\s+(\d+)/i);
	if (!match) return undefined;
	return Number.parseInt(match[1], 10);
}

function diffStats(diff: string) {
	let additions = 0;
	let removals = 0;

	for (const line of diff.split("\n")) {
		if (line.startsWith("+++") || line.startsWith("---")) continue;
		if (line.startsWith("+")) additions++;
		if (line.startsWith("-")) removals++;
	}

	return { additions, removals };
}

function countListedLines(text: string): number {
	return stripTrailingNoticeBlock(text)
		.split("\n")
		.filter((line) => line.trim().length > 0).length;
}

function addTruncationWarning(warnings: string[], details: { truncation?: { truncated?: boolean } } | undefined, label = "output truncated") {
	if (details?.truncation?.truncated) warnings.push(label);
}

export function summarizeBuiltinCall(toolName: BuiltinToolName, args: any): NormalizedCall {
	switch (toolName) {
		case "read": {
			const meta: string[] = [];
			if (typeof args.offset === "number") meta.push(`offset ${args.offset}`);
			if (typeof args.limit === "number") meta.push(`limit ${args.limit}`);
			return { primary: args.path ?? "", meta };
		}
		case "bash": {
			const meta: string[] = [];
			if (typeof args.timeout === "number") meta.push(`timeout ${args.timeout}s`);
			return { primary: args.command ?? "", meta };
		}
		case "edit":
			return { primary: args.path ?? "", meta: [`${args.edits?.length ?? 0} ${pluralize(args.edits?.length ?? 0, "block")}`] };
		case "write": {
			const content = typeof args.content === "string" ? args.content : "";
			const lineCount = countLines(content);
			return { primary: args.path ?? "", meta: [`${lineCount} ${pluralize(lineCount, "line")}`, `${byteCount(content)} bytes`] };
		}
		case "grep": {
			const meta: string[] = [];
			if (args.path) meta.push(`in ${args.path}`);
			if (args.glob) meta.push(`glob ${args.glob}`);
			if (typeof args.context === "number" && args.context > 0) meta.push(`±${args.context}`);
			if (args.ignoreCase) meta.push("ignore case");
			if (args.literal) meta.push("literal");
			if (typeof args.limit === "number") meta.push(`limit ${args.limit}`);
			return { primary: args.pattern ?? "", meta };
		}
		case "find": {
			const meta: string[] = [];
			if (args.path) meta.push(`in ${args.path}`);
			if (typeof args.limit === "number") meta.push(`limit ${args.limit}`);
			return { primary: args.pattern ?? "", meta };
		}
		case "ls": {
			const meta: string[] = [];
			if (typeof args.limit === "number") meta.push(`limit ${args.limit}`);
			return { primary: args.path ?? ".", meta };
		}
	}
}

export function summarizeBuiltinResult(toolName: BuiltinToolName, input: { args: any; result: AgentToolResult<any>; status: Exclude<ToolStatus, "partial"> }): NormalizedToolResult {
	const { args, result, status } = input;
	const details = result.details as any;
	const text = result.content.find((part) => part.type === "text")?.text ?? "";
	const warnings: string[] = [];

	switch (toolName) {
		case "read": {
			addTruncationWarning(warnings, details, "file output truncated");
			const hasImage = result.content.some((part) => part.type === "image");
			const visibleText = stripTrailingNoticeBlock(text);
			const lineCount = countLines(visibleText);
			return {
				status,
				primaryLabel: status === "error" ? "read failed" : hasImage ? "image loaded" : `${lineCount} ${pluralize(lineCount, "line")}`,
				secondaryLabels: hasImage ? [{ text: "image", tone: "accent" }] : [],
				text,
				warnings,
				tokens: {
					readTokens: countPreviewTokens(visibleText),
				},
			};
		}
		case "bash": {
			addTruncationWarning(warnings, details);
			if (details?.fullOutputPath) warnings.push(`full output saved to ${details.fullOutputPath}`);
			const outputWithoutNotice = stripTrailingNoticeBlock(text);
			const lineCount = countLines(outputWithoutNotice);
			const exitCode = parseExitCode(text);
			const lastOutput = truncateInline(lastNonEmptyLine(outputWithoutNotice), 72);
			return {
				status,
				primaryLabel: status === "error" ? `exit ${exitCode ?? "error"}` : "command finished",
				secondaryLabels: [
					{ text: `${lineCount} ${pluralize(lineCount, "line")}`, tone: "muted" },
					...(lastOutput ? [{ text: `last: ${lastOutput}`, tone: "dim" as const }] : []),
				],
				text,
				warnings,
				previewDirection: "tail",
				tokens: {
					writeTokens: countPreviewTokens(typeof args.command === "string" ? args.command : ""),
					readTokens: countPreviewTokens(outputWithoutNotice),
				},
			};
		}
		case "edit": {
			const diff = details?.diff ?? "";
			const { additions, removals } = diffStats(diff);
			const previewText = status === "success" && diff ? diff : text;
			const writeTokens = Array.isArray(args.edits)
				? sumPreviewTokens(args.edits.map((edit: { newText?: string }) => edit?.newText))
				: undefined;
			return {
				status,
				primaryLabel: status === "error" ? "edit failed" : `${args.edits?.length ?? 0} ${pluralize(args.edits?.length ?? 0, "block")} replaced`,
				secondaryLabels: [
					...(diff ? [{ text: `+${additions}`, tone: "success" as const }, { text: `-${removals}`, tone: "error" as const }] : []),
					...(typeof details?.firstChangedLine === "number" ? [{ text: `line ${details.firstChangedLine}`, tone: "muted" as const }] : []),
				],
				text: previewText,
				warnings,
				tokens: {
					writeTokens,
					readTokens: countPreviewTokens(stripTrailingNoticeBlock(previewText)),
				},
			};
		}
		case "write": {
			const previewText = typeof args.content === "string" ? args.content : text;
			const lineCount = countLines(previewText);
			const bytes = byteCount(previewText);
			return {
				status,
				primaryLabel: status === "error" ? "write failed" : `${bytes} bytes written`,
				secondaryLabels: [{ text: `${lineCount} ${pluralize(lineCount, "line")}`, tone: "muted" }],
				text: previewText,
				warnings,
				tokens: {
					writeTokens: countPreviewTokens(typeof args.content === "string" ? args.content : ""),
				},
			};
		}
		case "grep": {
			addTruncationWarning(warnings, details);
			if (details?.matchLimitReached) warnings.push(`${details.matchLimitReached} match limit reached`);
			if (details?.linesTruncated) warnings.push("long lines shortened");
			const cleanText = stripTrailingNoticeBlock(text);
			const matches = countMatches(cleanText, /:\d+:/);
			const files = countUniqueGrepFiles(cleanText);
			return {
				status,
				primaryLabel: status === "error" ? "grep failed" : matches > 0 ? `${matches} ${pluralize(matches, "match")}` : "no matches",
				secondaryLabels: files > 0 ? [{ text: `${files} ${pluralize(files, "file")}`, tone: "muted" }] : [],
				text,
				warnings,
				tokens: {
					readTokens: countPreviewTokens(cleanText),
				},
			};
		}
		case "find": {
			addTruncationWarning(warnings, details);
			if (details?.resultLimitReached) warnings.push(`${details.resultLimitReached} result limit reached`);
			const cleanText = stripTrailingNoticeBlock(text);
			const count = text.includes("No files found") ? 0 : countListedLines(text);
			return {
				status,
				primaryLabel: status === "error" ? "find failed" : count > 0 ? `${count} ${pluralize(count, "file")}` : "no files found",
				secondaryLabels: [],
				text,
				warnings,
				tokens: {
					readTokens: countPreviewTokens(cleanText),
				},
			};
		}
		case "ls": {
			addTruncationWarning(warnings, details);
			if (details?.entryLimitReached) warnings.push(`${details.entryLimitReached} entry limit reached`);
			const cleanText = stripTrailingNoticeBlock(text);
			const count = text.includes("(empty directory)") ? 0 : countListedLines(text);
			const kinds = countLsKinds(cleanText);
			return {
				status,
				primaryLabel: status === "error" ? "ls failed" : count > 0 ? `${count} ${pluralize(count, "entry")}` : "empty directory",
				secondaryLabels: count > 0 ? [{ text: `${kinds.dirs} ${pluralize(kinds.dirs, "dir")}`, tone: "muted" }, { text: `${kinds.files} ${pluralize(kinds.files, "file")}`, tone: "muted" }] : [],
				text,
				warnings,
				tokens: {
					readTokens: countPreviewTokens(cleanText),
				},
			};
		}
	}
}
