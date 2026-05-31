import type { ExtensionAPI, ExtensionContext, ToolCallEvent, ToolResultEvent } from "@mariozechner/pi-coding-agent";

type TraceState = {
	enabled: boolean;
	sequence: number;
	phase: "idle" | "model" | "tools";
};

const STATE_ENTRY_TYPE = "hook-trace-state";
const WIDGET_KEY = "hook-trace";
const MAX_LINES = 16;

function restoreState(ctx: ExtensionContext): TraceState {
	const entry = ctx.sessionManager
		.getBranch()
		.filter((item: { type: string; customType?: string }) => item.type === "custom" && item.customType === STATE_ENTRY_TYPE)
		.pop() as { data?: Partial<TraceState> } | undefined;

	return {
		enabled: entry?.data?.enabled === true,
		sequence: 0,
		phase: "idle",
	};
}

function summarizeToolCall(event: ToolCallEvent): string {
	const input = event.input;
	if (event.toolName === "bash" && typeof input === "object" && input && "command" in input) {
		const command = String((input as { command?: unknown }).command ?? "").replace(/\s+/g, " ").trim();
		return command ? `command=${command.slice(0, 100)}` : "";
	}
	if (event.toolName === "read" && typeof input === "object" && input && "path" in input) {
		return `path=${String((input as { path?: unknown }).path ?? "")}`;
	}
	return "";
}

function summarizeToolResult(event: ToolResultEvent): string {
	const status = event.isError ? "error" : "ok";
	const parts = [status];
	if (event.content.length > 0 && event.content[0]?.type === "text") {
		parts.push(`text=${event.content[0].text.slice(0, 80).replace(/\s+/g, " ")}`);
	}
	return parts.join(" ");
}

export default function hookTraceExtension(pi: ExtensionAPI) {
	let enabled = false;
	let sequence = 0;
	let phase: TraceState["phase"] = "idle";
	let lines: string[] = [];
	let shuttingDown = false;

	function isStaleContextError(error: unknown): boolean {
		return error instanceof Error && error.message.includes("ctx is stale after session replacement or reload");
	}

	function safeUI(action: () => void) {
		if (shuttingDown) return;
		try {
			action();
		} catch (error) {
			if (!isStaleContextError(error)) throw error;
		}
	}

	function persist(enabledValue: boolean) {
		pi.appendEntry(STATE_ENTRY_TYPE, { enabled: enabledValue });
	}

	function setPhase(next: TraceState["phase"]) {
		phase = next;
	}

	function renderWidget(ctx: ExtensionContext) {
		if (!ctx.hasUI) return;
		safeUI(() => {
			ctx.ui.setWidget(WIDGET_KEY, enabled ? ["Hook trace", ...lines] : []);
		});
	}

	function pushLine(ctx: ExtensionContext, line: string) {
		if (!enabled) return;
		lines = [...lines, line].slice(-MAX_LINES);
		renderWidget(ctx);
	}

	function sendDivider(ctx: ExtensionContext, next: TraceState["phase"], reason: string) {
		if (!enabled) return;
		if (phase === next) return;
		phase = next;
		sequence += 1;
		pushLine(ctx, `[${next.toUpperCase()}] #${String(sequence).padStart(2, "0")} entering ${next} (${reason})`);
	}

	function sendTrace(ctx: ExtensionContext, label: string, body: string) {
		if (!enabled) return;
		sequence += 1;
		pushLine(ctx, `[${phase.toUpperCase()}] #${String(sequence).padStart(2, "0")} ${label}${body ? ` — ${body}` : ""}`);
	}

	pi.registerCommand("hook-trace", {
		description: "Show selected hooks in a user-only widget (/hook-trace on|off|status)",
		getArgumentCompletions: (prefix) => {
			const options = ["on", "off", "status"];
			const items = options.filter((option) => option.startsWith(prefix.toLowerCase()));
			return items.length > 0 ? items.map((value) => ({ value, label: value })) : null;
		},
		handler: async (args, ctx) => {
			const command = args.trim().toLowerCase();
			if (!command || command === "status") {
				renderWidget(ctx);
				safeUI(() => {
					ctx.ui.notify(`Hook trace is ${enabled ? "on" : "off"}.`, "info");
				});
				return;
			}
			if (command !== "on" && command !== "off") {
				safeUI(() => {
					ctx.ui.notify("Usage: /hook-trace on|off|status", "warning");
				});
				return;
			}
			enabled = command === "on";
			persist(enabled);
			if (!enabled) {
				lines = [];
				safeUI(() => {
					ctx.ui.setWidget(WIDGET_KEY, []);
				});
			} else {
				renderWidget(ctx);
			}
			safeUI(() => {
				ctx.ui.notify(`Hook trace ${enabled ? "enabled" : "disabled"}.`, "info");
			});
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		shuttingDown = false;
		const state = restoreState(ctx);
		enabled = state.enabled;
		sequence = state.sequence;
		phase = state.phase;
		renderWidget(ctx);
	});

	pi.on("session_shutdown", async () => {
		shuttingDown = true;
	});

	pi.on("before_agent_start", async (event, ctx) => {
		sequence = 0;
		sendDivider(ctx, "model", "before_agent_start");
		sendTrace(ctx, "before_agent_start", `prompt=${JSON.stringify(event.prompt.slice(0, 140))}`);
	});

	pi.on("agent_start", async (_event, ctx) => {
		sendTrace(ctx, "agent_start", "agent loop started");
	});

	pi.on("turn_start", async (event, ctx) => {
		sendTrace(ctx, "turn_start", `turn=${event.turnIndex}`);
	});

	pi.on("context", async (event, ctx) => {
		sendDivider(ctx, "model", "context");
		sendTrace(ctx, "context", `messages=${event.messages.length}`);
	});

	pi.on("before_provider_request", async (_event, ctx) => {
		const model = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "unknown-model";
		sendTrace(ctx, "before_provider_request", model);
	});

	pi.on("after_provider_response", async (event, ctx) => {
		sendTrace(ctx, "after_provider_response", `status=${event.status}`);
	});

	pi.on("tool_execution_start", async (event, ctx) => {
		sendDivider(ctx, "tools", "tool_execution_start");
		sendTrace(ctx, "tool_execution_start", `${event.toolName}`);
	});

	pi.on("tool_call", async (event, ctx) => {
		sendTrace(ctx, "tool_call", `${event.toolName}${summarizeToolCall(event) ? ` ${summarizeToolCall(event)}` : ""}`);
	});

	pi.on("tool_result", async (event, ctx) => {
		sendTrace(ctx, "tool_result", `${event.toolName} ${summarizeToolResult(event)}`);
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		sendTrace(ctx, "tool_execution_end", `${event.toolName} ${event.isError ? "error" : "ok"}`);
	});

	pi.on("turn_end", async (event, ctx) => {
		sendTrace(ctx, "turn_end", `turn=${event.turnIndex} tools=${event.toolResults.length}`);
		setPhase("idle");
		renderWidget(ctx);
	});

	pi.on("agent_end", async (event, ctx) => {
		sendTrace(ctx, "agent_end", `messages=${event.messages.length}`);
		sendDivider(ctx, "idle", "agent_end");
	});
}
