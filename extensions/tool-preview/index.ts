import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { TOOL_PREVIEW_CONFIG_PATH, ToolPreviewConfigStore } from "./config.ts";
import { TOOL_SHELL_CONFIG_PATH, ToolShellConfigStore, installToolShellPatch } from "./shell.ts";
import { toolAdapters } from "./adapters.ts";
import { installGenericToolPreviewPatch } from "./generic-patch.ts";
import { registerToolPreviewOverrides } from "./override.ts";
import { installSubagentToolPreviewPatch } from "./subagent-preview.ts";
import { setLivePreviewModel } from "./token-counts.ts";

function report(message: string, ctx: { hasUI: boolean; ui: { notify: (message: string, level: "info" | "warning" | "error") => void } }, level: "info" | "warning" | "error") {
	if (ctx.hasUI) ctx.ui.notify(message, level);
	else console.log(message);
}

export default function (pi: ExtensionAPI) {
	const configStore = new ToolPreviewConfigStore();
	const shellConfigStore = new ToolShellConfigStore();
	let currentTheme:
		| {
				bg: (token: any, text: string) => string;
				fg: (tone: string, text: string) => string;
				bold: (text: string) => string;
		  }
		| undefined;
	configStore.load();
	shellConfigStore.load();
	installToolShellPatch(shellConfigStore, () => currentTheme);
	installGenericToolPreviewPatch(configStore, () => currentTheme);

	pi.on("session_start", async (_event, ctx) => {
		setLivePreviewModel(ctx.model ?? undefined);
		currentTheme = ctx.ui.theme as {
			bg: (token: any, text: string) => string;
			fg: (tone: string, text: string) => string;
			bold: (text: string) => string;
		};
	});

	pi.on("model_select", async (event) => {
		setLivePreviewModel(event.model ?? undefined);
	});

	pi.registerCommand("tool-preview-path", {
		description: "Show the tool preview config path",
		handler: async (_args, ctx) => {
			report(`Tool preview config: ${TOOL_PREVIEW_CONFIG_PATH}`, ctx, "info");
		},
	});

	pi.registerCommand("tool-preview-reload", {
		description: "Reload tool preview config from disk",
		handler: async (_args, ctx) => {
			const result = configStore.load();
			if (!result.ok) {
				report(`Failed to load tool preview config: ${result.error}`, ctx, "error");
				return;
			}

			const status = result.found ? "reloaded config" : "config file not found, using defaults";
			report(`Tool preview ${status}: ${TOOL_PREVIEW_CONFIG_PATH}`, ctx, "info");
		},
	});

	pi.registerCommand("tool-shell-path", {
		description: "Show the tool shell config path",
		handler: async (_args, ctx) => {
			report(`Tool shell config: ${TOOL_SHELL_CONFIG_PATH}`, ctx, "info");
		},
	});

	pi.registerCommand("tool-shell-reload", {
		description: "Reload tool shell config from disk",
		handler: async (_args, ctx) => {
			const result = shellConfigStore.load();
			if (!result.ok) {
				report(`Failed to load tool shell config: ${result.error}`, ctx, "error");
				return;
			}

			const status = result.found ? "reloaded config" : "config file not found, using defaults";
			report(`Tool shell ${status}: ${TOOL_SHELL_CONFIG_PATH}`, ctx, "info");
		},
	});

	registerToolPreviewOverrides(pi, configStore, toolAdapters);
	installSubagentToolPreviewPatch(configStore);
}
