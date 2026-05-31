import { ToolExecutionComponent } from "@mariozechner/pi-coding-agent";
import { Spacer } from "@mariozechner/pi-tui";
import { TOOL_SHELL_CONFIG_PATH, ToolShellConfigStore } from "./shell-config.ts";
import type { ShellBgSetting, ThemeBgToken, ToolShellSettings } from "./shell-types.ts";

function resolveBgToken(setting: ShellBgSetting, fallback: ThemeBgToken): ThemeBgToken | undefined {
	if (setting === "none") return undefined;
	if (setting === "default") return fallback;
	return setting;
}

function getBgFn(
	settings: ToolShellSettings,
	isPartial: boolean,
	isError: boolean,
	getTheme: () => { bg: (token: ThemeBgToken, text: string) => string } | undefined,
) {
	const token = isPartial
		? resolveBgToken(settings.pendingBg, "toolPendingBg")
		: isError
			? resolveBgToken(settings.errorBg, "toolErrorBg")
			: resolveBgToken(settings.successBg, "toolSuccessBg");
	if (!token) return undefined;
	return (text: string) => getTheme()?.bg(token, text) ?? text;
}

function updateLeadingSpacer(component: any, lines: number) {
	if (!Array.isArray(component.children)) return;

	while (component.children[0]?.constructor?.name === "Spacer" && component.children[1]?.constructor?.name === "Spacer") {
		component.children.shift();
	}

	const firstChild = component.children[0];
	if (firstChild?.constructor?.name === "Spacer") {
		if (lines > 0 && typeof firstChild.setLines === "function") {
			firstChild.setLines(lines);
		} else if (lines === 0) {
			component.removeChild(firstChild);
		}
		return;
	}

	if (lines > 0) {
		component.children.unshift(new Spacer(lines));
		component.invalidate?.();
	}
}

function applyBoxLikeStyle(target: any, settings: ToolShellSettings, bgFn: ((text: string) => string) | undefined) {
	if (!target) return;
	if (typeof target.setBgFn === "function") target.setBgFn(bgFn);
	if (typeof target.setCustomBgFn === "function") target.setCustomBgFn(bgFn);
	if ("paddingX" in target) target.paddingX = settings.paddingX;
	if ("paddingY" in target) target.paddingY = settings.paddingY;
	if (typeof target.invalidate === "function") target.invalidate();
}

export function installToolShellPatch(
	configStore: ToolShellConfigStore,
	getTheme: () => { bg: (token: ThemeBgToken, text: string) => string } | undefined,
) {
	const proto = ToolExecutionComponent.prototype as any;
	if (proto.__toolShellPatchApplied) return;

	const originalUpdateDisplay = proto.updateDisplay;
	if (typeof originalUpdateDisplay !== "function") return;

	proto.updateDisplay = function (...args: any[]) {
		const result = originalUpdateDisplay.apply(this, args);
		const settings = configStore.getToolSettings(this.toolName ?? "read");
		const bgFn = getBgFn(settings, this.isPartial ?? true, this.result?.isError ?? false, getTheme);

		updateLeadingSpacer(this, settings.outerSpacing);
		applyBoxLikeStyle(this.contentBox, settings, bgFn);
		applyBoxLikeStyle(this.contentText, settings, bgFn);

		return result;
	};

	proto.__toolShellPatchApplied = true;
}

export { TOOL_SHELL_CONFIG_PATH, ToolShellConfigStore };
