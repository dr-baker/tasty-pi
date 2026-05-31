import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default function openAIRequestCapture(pi: ExtensionAPI) {
	pi.on("before_provider_request", (event, ctx) => {
		const model = ctx.model;
		if (!model) return;
		if (model.provider !== "openai" && model.provider !== "openai-codex") return;

		const logPath = process.env.PI_OPENAI_PAYLOAD_LOG;
		if (!logPath) return;

		const payload = isRecord(event.payload) ? event.payload : {};
		const text = isRecord(payload.text) ? payload.text : undefined;
		const entry = {
			timestamp: new Date().toISOString(),
			provider: model.provider,
			model: model.id,
			api: model.api,
			topLevelVerbosity: payload.verbosity ?? null,
			textVerbosity: text?.verbosity ?? null,
			payload,
		};

		const resolvedLogPath = resolve(logPath);
		mkdirSync(dirname(resolvedLogPath), { recursive: true });
		appendFileSync(resolvedLogPath, `${JSON.stringify(entry)}\n`);
	});
}
