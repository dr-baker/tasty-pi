import type { NormalizedCall, NormalizedToolResult, ToolStatus } from "./types.ts";
import {
	countLines,
	lastNonEmptyLine,
	pluralize,
	stripTrailingNoticeBlock,
	truncateInline,
} from "./preview.ts";
import { countPreviewTokens, sumPreviewTokens } from "./token-counts.ts";

const PRIMARY_ARG_KEYS = [
	"command",
	"path",
	"url",
	"query",
	"pattern",
	"task",
	"title",
	"name",
	"message",
	"text",
	"prompt",
	"description",
	"branchName",
	"model",
	"agent",
	"id",
];

function isScalar(value: unknown): value is string | number | boolean {
	return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function compactJson(value: unknown, maxChars: number): string {
	try {
		return truncateInline(JSON.stringify(value), maxChars);
	} catch {
		return "";
	}
}

function formatScalar(value: string | number | boolean): string {
	if (typeof value === "string") return value;
	return String(value);
}

function compactKeyValue(key: string, value: unknown, maxChars = 40): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (isScalar(value)) return `${key}=${truncateInline(formatScalar(value), maxChars)}`;
	if (Array.isArray(value)) return `${key}[${value.length}]`;
	if (typeof value === "object") return `${key}{…}`;
	return `${key}=${truncateInline(String(value), maxChars)}`;
}

function collectPreviewStrings(value: unknown, maxParts = 8): string[] {
	const parts: string[] = [];
	const visit = (input: unknown) => {
		if (parts.length >= maxParts || input === undefined || input === null) return;
		if (typeof input === "string") {
			const trimmed = input.trim();
			if (trimmed) parts.push(trimmed);
			return;
		}
		if (typeof input === "number" || typeof input === "boolean") {
			parts.push(String(input));
			return;
		}
		if (Array.isArray(input)) {
			for (const item of input) {
				visit(item);
				if (parts.length >= maxParts) break;
			}
			return;
		}
		if (typeof input === "object") {
			for (const value of Object.values(input as Record<string, unknown>)) {
				visit(value);
				if (parts.length >= maxParts) break;
			}
		}
	};
	visit(value);
	return parts;
}

function buildGenericWarnings(details: any): string[] {
	const warnings: string[] = [];
	if (details?.truncation?.truncated) warnings.push("output truncated");
	if (details?.fullOutputPath) warnings.push(`full output saved to ${details.fullOutputPath}`);
	if (details?.outputFile) warnings.push(`full output saved to ${details.outputFile}`);
	if (details?.scriptFile) warnings.push(`script saved to ${details.scriptFile}`);
	if (details?.summaryError) warnings.push(`code summary unavailable: ${details.summaryError}`);
	if (details?.resultSummaryError) warnings.push(`result summary unavailable: ${details.resultSummaryError}`);
	for (const [key, label] of [
		["matchLimitReached", "match limit reached"],
		["resultLimitReached", "result limit reached"],
		["entryLimitReached", "entry limit reached"],
	] as const) {
		const value = details?.[key];
		if (typeof value === "number" && Number.isFinite(value) && value > 0) warnings.push(`${value} ${label}`);
	}
	if (details?.linesTruncated) warnings.push("long lines shortened");
	return warnings;
}

function parseExitCode(text: string): number | undefined {
	const match = text.match(/(?:Command exited with code|exit code:|exit)\s+(\d+)/i);
	if (!match) return undefined;
	return Number.parseInt(match[1], 10);
}

export function summarizeGenericCall(toolName: string, args: any): NormalizedCall {
	if (!args || typeof args !== "object" || Array.isArray(args)) {
		return { primary: isScalar(args) ? formatScalar(args) : compactJson(args, 96) };
	}

	const record = args as Record<string, unknown>;
	if (toolName === "execute") {
		const language = typeof record.language === "string" ? record.language : "script";
		const code = typeof record.code === "string" ? record.code.trim() : "";
		const firstLine = code.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim();
		const meta = [
			firstLine ? `code=${truncateInline(firstLine, 48)}` : undefined,
			Array.isArray(record.args) && record.args.length > 0 ? `args[${record.args.length}]` : undefined,
			typeof record.cwd === "string" ? `cwd=${truncateInline(record.cwd, 28)}` : undefined,
		].filter((part): part is string => Boolean(part));
		return { primary: language, meta };
	}

	const keys = Object.keys(record);
	const primaryKey = PRIMARY_ARG_KEYS.find((key) => isScalar(record[key]) && String(record[key]).trim().length > 0);
	const primary = primaryKey ? formatScalar(record[primaryKey] as string | number | boolean) : compactJson(args, 96);

	const meta: string[] = [];
	for (const key of keys) {
		if (key === primaryKey) continue;
		const token = compactKeyValue(key, record[key]);
		if (!token) continue;
		meta.push(token);
		if (meta.length >= 3) break;
	}
	const remaining = keys.filter((key) => key !== primaryKey).length - meta.length;
	if (remaining > 0) meta.push(`+${remaining} more`);

	return { primary, meta };
}

export function summarizeGenericPartial(toolName: string, args: any, result: { content?: Array<{ type: string; text?: string }>; details?: any }): NormalizedToolResult {
	const text = Array.isArray(result.content)
		? result.content
				.flatMap((part) => (part?.type === "text" && typeof part.text === "string" ? [part.text] : []))
				.join("\n\n")
		: "";
	return {
		status: "partial",
		primaryLabel: toolName === "bash" ? "Running" : "Working",
		text,
		warnings: buildGenericWarnings(result.details),
		tokens: {
			writeTokens: sumPreviewTokens(collectPreviewStrings(args)),
			readTokens: countPreviewTokens(stripTrailingNoticeBlock(text)),
		},
	};
}

export function summarizeGenericResult(
	toolName: string,
	input: { args: any; result: { content?: Array<{ type: string; text?: string }>; details?: any }; status: Exclude<ToolStatus, "partial"> },
): NormalizedToolResult {
	const { args, result, status } = input;
	const text = Array.isArray(result.content)
		? result.content
				.flatMap((part) => (part?.type === "text" && typeof part.text === "string" ? [part.text] : []))
				.join("\n\n")
		: "";
	const cleanText = stripTrailingNoticeBlock(text);
	const executeDetails = toolName === "execute" ? (result.details as any) : undefined;
	const renderText = executeDetails?.outputFile
		? [`Full output: ${executeDetails.outputFile}`, executeDetails.scriptFile ? `Script: ${executeDetails.scriptFile}` : undefined]
				.filter((line): line is string => Boolean(line))
				.join("\n")
		: text;
	const lineCount = countLines(cleanText);
	const imageCount = Array.isArray(result.content) ? result.content.filter((part) => part?.type === "image").length : 0;
	const exitCode = parseExitCode(cleanText);
	const warnings = buildGenericWarnings(result.details);
	const secondaryLabels = [] as Array<{ text: string; tone: "muted" | "dim" | "accent" | "error" }>;
	if (lineCount > 0) secondaryLabels.push({ text: `${lineCount} ${pluralize(lineCount, "line")}`, tone: "muted" });
	if (imageCount > 0) secondaryLabels.push({ text: `${imageCount} ${pluralize(imageCount, "image")}`, tone: "accent" });
	const tail = truncateInline(lastNonEmptyLine(cleanText), 72);
	if (tail && lineCount > 1) secondaryLabels.push({ text: `last: ${tail}`, tone: status === "error" ? "error" : "dim" });

	let primaryLabel = "done";
	if (toolName === "execute" && typeof executeDetails?.resultSummary === "string" && executeDetails.resultSummary.trim()) {
		primaryLabel = `Completed: ${executeDetails.resultSummary.trim()}`;
	} else if (status === "error") primaryLabel = exitCode !== undefined ? `exit ${exitCode}` : `${toolName} failed`;
	else if (imageCount > 0 && lineCount === 0) primaryLabel = `${imageCount} ${pluralize(imageCount, "image")}`;
	else if (lineCount === 0) primaryLabel = "done";
	else if (lineCount === 1) primaryLabel = "1 line";
	else primaryLabel = `${lineCount} lines`;

	return {
		status,
		primaryLabel,
		secondaryLabels: toolName === "execute" ? [] : secondaryLabels,
		text: renderText,
		warnings,
		tokens: {
			writeTokens: sumPreviewTokens(collectPreviewStrings(args)),
			readTokens: countPreviewTokens(cleanText),
		},
	};
}
