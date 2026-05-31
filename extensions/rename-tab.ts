import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";

function buildTitle(pi: ExtensionAPI, cwd: string): string {
	const sessionName = pi.getSessionName()?.trim();
	if (sessionName) return `π - ${sessionName}`;
	return `π - ${path.basename(cwd)}`;
}

function syncTitle(pi: ExtensionAPI, ctx: ExtensionContext): void {
	if (!ctx.hasUI) return;
	ctx.ui.setTitle(buildTitle(pi, ctx.cwd));
}

export default function renameTabExtension(pi: ExtensionAPI) {
	const syncTitleSoon = (ctx: ExtensionContext) => {
		syncTitle(pi, ctx);
		setTimeout(() => syncTitle(pi, ctx), 300);
	};

	pi.on("session_start", async (_event, ctx) => {
		syncTitleSoon(ctx);
	});

	pi.registerCommand("rename", {
		description: "Rename the session and terminal tab",
		handler: async (args, ctx) => {
			const providedName = args.trim();
			const nextName = providedName || (await ctx.ui.input("Rename session", pi.getSessionName() ?? "New session name"))?.trim();

			if (!nextName) {
				ctx.ui.notify("Rename cancelled", "info");
				return;
			}

			pi.setSessionName(nextName);
			syncTitle(pi, ctx);
			ctx.ui.notify(`Renamed session to ${nextName}`, "success");
		},
	});
}
