import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import type { ShellBgSetting, ThemeBgToken, ToolShellConfigFile, ToolShellSettings } from "./shell-types.ts";

const DEFAULT_SETTINGS: ToolShellSettings = {
	paddingX: 0,
	paddingY: 0,
	outerSpacing: 0,
	pendingBg: "default",
	successBg: "default",
	errorBg: "default",
};

const BG_TOKENS = new Set<ThemeBgToken>([
	"selectedBg",
	"userMessageBg",
	"customMessageBg",
	"toolPendingBg",
	"toolSuccessBg",
	"toolErrorBg",
]);

export const TOOL_SHELL_CONFIG_PATH = join(homedir(), ".pi", "agent", "tool-shell.yaml");

function normalizeNumber(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
	return Math.max(0, Math.floor(value));
}

function isBgSetting(value: unknown): value is ShellBgSetting {
	return value === "default" || value === "none" || BG_TOKENS.has(value as ThemeBgToken);
}

function normalizePartialSettings(input: unknown): Partial<ToolShellSettings> {
	if (!input || typeof input !== "object") return {};

	const raw = input as Record<string, unknown>;
	const paddingX = normalizeNumber(raw.paddingX ?? raw.padding_x);
	const paddingY = normalizeNumber(raw.paddingY ?? raw.padding_y);
	const outerSpacing = normalizeNumber(raw.outerSpacing ?? raw.outer_spacing ?? raw.spacing);
	const pendingBgValue = raw.pendingBg ?? raw.pending_bg;
	const successBgValue = raw.successBg ?? raw.success_bg;
	const errorBgValue = raw.errorBg ?? raw.error_bg;
	const pendingBg = isBgSetting(pendingBgValue) ? pendingBgValue : undefined;
	const successBg = isBgSetting(successBgValue) ? successBgValue : undefined;
	const errorBg = isBgSetting(errorBgValue) ? errorBgValue : undefined;

	return {
		...(paddingX === undefined ? {} : { paddingX }),
		...(paddingY === undefined ? {} : { paddingY }),
		...(outerSpacing === undefined ? {} : { outerSpacing }),
		...(pendingBg === undefined ? {} : { pendingBg }),
		...(successBg === undefined ? {} : { successBg }),
		...(errorBg === undefined ? {} : { errorBg }),
	};
}

function finalizeSettings(input: Partial<ToolShellSettings>): ToolShellSettings {
	return {
		paddingX: input.paddingX ?? DEFAULT_SETTINGS.paddingX,
		paddingY: input.paddingY ?? DEFAULT_SETTINGS.paddingY,
		outerSpacing: input.outerSpacing ?? DEFAULT_SETTINGS.outerSpacing,
		pendingBg: input.pendingBg ?? DEFAULT_SETTINGS.pendingBg,
		successBg: input.successBg ?? DEFAULT_SETTINGS.successBg,
		errorBg: input.errorBg ?? DEFAULT_SETTINGS.errorBg,
	};
}

export class ToolShellConfigStore {
	private config: ToolShellConfigFile = {};
	private error: string | undefined;

	load(): { ok: boolean; error?: string; found: boolean } {
		if (!existsSync(TOOL_SHELL_CONFIG_PATH)) {
			this.config = {};
			this.error = undefined;
			return { ok: true, found: false };
		}

		try {
			const raw = readFileSync(TOOL_SHELL_CONFIG_PATH, "utf8");
			const parsed = YAML.parse(raw);
			this.config = parsed && typeof parsed === "object" ? (parsed as ToolShellConfigFile) : {};
			this.error = undefined;
			return { ok: true, found: true };
		} catch (error) {
			this.config = {};
			this.error = error instanceof Error ? error.message : String(error);
			return { ok: false, error: this.error, found: true };
		}
	}

	getLastError() {
		return this.error;
	}

	getToolSettings(toolName: string): ToolShellSettings {
		const aliasName = toolName === "rg" ? "grep" : toolName === "grep" ? "rg" : undefined;
		const toolConfig = this.config.tools?.[toolName] ?? (aliasName ? this.config.tools?.[aliasName] : undefined);
		const merged = {
			...DEFAULT_SETTINGS,
			...normalizePartialSettings(this.config.defaults),
			...normalizePartialSettings(toolConfig),
		};
		return finalizeSettings(merged);
	}
}
