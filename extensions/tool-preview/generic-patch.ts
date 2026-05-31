import { Text, truncateToWidth } from "@mariozechner/pi-tui";
import { ToolExecutionComponent } from "@mariozechner/pi-coding-agent";
import { ToolPreviewConfigStore } from "./config.ts";
import { formatCall, formatResult, summarizeNormalizedResult } from "./format.ts";
import { summarizeGenericCall, summarizeGenericPartial, summarizeGenericResult } from "./generic-summary.ts";
import { formatPreviewTokenLabels } from "./token-counts.ts";
import type { SummaryToken, TokenPreviewUsage } from "./types.ts";

const SHORT_SCRIPT_WORDS = 80;

type ThemeFacade = { fg: (tone: string, text: string) => string; bold: (text: string) => string };

function oneLine(text: string) {
	return {
		render(width: number): string[] {
			return [truncateToWidth(text, Math.max(0, width), "...")];
		},
		invalidate() {},
	};
}

function getThemeFacade(getTheme: () => ThemeFacade | undefined): ThemeFacade {
	const theme = getTheme();
	if (theme) return theme;
	return {
		fg: (_tone: string, text: string) => text,
		bold: (text: string) => text,
	};
}

function renderToken(token: SummaryToken, theme: ThemeFacade): string {
	return theme.fg(token.tone ?? "text", token.text);
}

function formatTokenSuffix(tokens: TokenPreviewUsage | undefined, theme: ThemeFacade): string {
	const labels = formatPreviewTokenLabels(tokens);
	if (labels.length === 0) return "";
	const separator = theme.fg("dim", " · ");
	return `${separator}${labels.map((label) => renderToken(label, theme)).join(separator)}`;
}

function formatExecuteResultTokenSuffix(toolName: string, args: any, result: any, isError: boolean, theme: ThemeFacade): string {
	if (toolName !== "execute" || !result) return "";
	const normalized = summarizeGenericResult(toolName, {
		args,
		result,
		status: isError ? "error" : "success",
	});
	return formatTokenSuffix(normalized.tokens, theme);
}

function wordCount(text: string): number {
	return text.trim().split(/\s+/).filter(Boolean).length;
}

function compactRawScript(code: unknown): string | undefined {
	if (typeof code !== "string") return undefined;
	const trimmed = code.trim();
	if (!trimmed || wordCount(trimmed) > SHORT_SCRIPT_WORDS) return undefined;
	const compact = trimmed.replace(/\s+/g, " ");
	return compact.length > 120 ? `${compact.slice(0, 117)}…` : compact;
}

export function installGenericToolPreviewPatch(
	configStore: ToolPreviewConfigStore,
	getTheme: () => { fg: (tone: string, text: string) => string; bold: (text: string) => string } | undefined,
) {
	const proto = ToolExecutionComponent.prototype as any;
	const patchVersion = 10;
	if (proto.__toolPreviewGenericPatchApplied === patchVersion) return;

	proto.createCallFallback = function () {
		const toolName = this.toolName ?? "tool";
		const settings = configStore.getToolSettings(toolName);
		const theme = getThemeFacade(getTheme);
		const details = this.result?.details;
		const executeSummary = toolName === "execute" && typeof details?.summary === "string" ? details.summary.trim() : "";
		const executeSummaryError = toolName === "execute" && typeof details?.summaryError === "string" ? details.summaryError.trim() : "";
		if (toolName === "execute" && !(this.expanded ?? false)) {
			const language = typeof this.args?.language === "string" ? this.args.language : "script";
			const rawScript = this.argsComplete ? compactRawScript(this.args?.code) : undefined;
			const label = rawScript || executeSummary || (this.executionStarted ? "running…" : "generating…");
			let rendered = `${theme.fg("toolTitle", theme.bold(`exec(${language})`))}: ${theme.fg(rawScript || executeSummary ? "accent" : "muted", label)}`;
			if (!rawScript && !executeSummary && executeSummaryError) rendered += ` ${theme.fg("warning", `(summary unavailable)`)}`;
			return oneLine(rendered);
		}
		const call = summarizeGenericCall(toolName, this.args);
		const rendered = formatCall(call, settings, theme, toolName);
		if (executeSummaryError && !(this.expanded ?? false)) {
			return oneLine(`${rendered} ${theme.fg("warning", `(summary unavailable)`)}`);
		}
		return oneLine(rendered);
	};

	proto.createResultFallback = function () {
		if (!this.result) return undefined;
		const toolName = this.toolName ?? "tool";
		const settings = configStore.getToolSettings(toolName);
		const theme = getThemeFacade(getTheme);
		const details = this.result?.details;
		const resultSummary = toolName === "execute" && typeof details?.resultSummary === "string" ? details.resultSummary.trim() : "";
		if (toolName === "execute" && resultSummary && !(this.expanded ?? false) && !this.isPartial) {
			const label = this.result?.isError ? "Failed" : "Completed";
			const tokenSuffix = formatExecuteResultTokenSuffix(toolName, this.args, this.result, this.result?.isError ?? false, theme);
			return oneLine(`${theme.fg(this.result?.isError ? "error" : "success", label)}: ${theme.fg("accent", resultSummary)}${tokenSuffix}`);
		}
		const normalized = this.isPartial
			? summarizeGenericPartial(toolName, this.args, this.result)
			: summarizeGenericResult(toolName, {
					args: this.args,
					result: this.result,
					status: this.result?.isError ? "error" : "success",
				});
		const summary = summarizeNormalizedResult(normalized, settings, this.expanded ?? false);
		return new Text(formatResult(summary, theme), 0, 0);
	};

	proto.formatToolExecution = function () {
		const toolName = this.toolName ?? "tool";
		const settings = configStore.getToolSettings(toolName);
		const theme = getThemeFacade(getTheme);
		const details = this.result?.details;
		const executeSummary = toolName === "execute" && typeof details?.summary === "string" ? details.summary.trim() : "";
		const language = typeof this.args?.language === "string" ? this.args.language : "script";
		const rawScript = this.argsComplete ? compactRawScript(this.args?.code) : undefined;
		const lines = [
			toolName === "execute" && !(this.expanded ?? false)
				? `${theme.fg("toolTitle", theme.bold(`exec(${language})`))}: ${theme.fg(rawScript || executeSummary ? "accent" : "muted", rawScript || executeSummary || (this.executionStarted ? "running…" : "generating…"))}`
				: formatCall(summarizeGenericCall(toolName, this.args), settings, theme, toolName),
		];
		if (this.result) {
			const resultSummary = toolName === "execute" && typeof this.result?.details?.resultSummary === "string" ? this.result.details.resultSummary.trim() : "";
			if (toolName === "execute" && resultSummary && !(this.expanded ?? false) && !this.isPartial) {
				const label = this.result?.isError ? "Failed" : "Completed";
				const tokenSuffix = formatExecuteResultTokenSuffix(toolName, this.args, this.result, this.result?.isError ?? false, theme);
				lines.push(`${theme.fg(this.result?.isError ? "error" : "success", label)}: ${theme.fg("accent", resultSummary)}${tokenSuffix}`);
			} else {
				const normalized = this.isPartial
					? summarizeGenericPartial(toolName, this.args, this.result)
					: summarizeGenericResult(toolName, {
							args: this.args,
							result: this.result,
							status: this.result?.isError ? "error" : "success",
					  });
				const summary = summarizeNormalizedResult(normalized, settings, this.expanded ?? false);
				lines.push(formatResult(summary, theme));
			}
		}
		return lines.join("\n");
	};

	proto.__toolPreviewGenericPatchApplied = patchVersion;
}
