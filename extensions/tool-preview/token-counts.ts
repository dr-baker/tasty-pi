import { Tiktoken } from "js-tiktoken/lite";
import o200k_base from "js-tiktoken/ranks/o200k_base";
import type { SummaryToken, TokenPreviewUsage } from "./types.ts";

const encoder = new Tiktoken(o200k_base);

type LiveModelLike = {
	provider?: string;
	id?: string;
	name?: string;
	cost?: {
		input?: number;
		output?: number;
		cacheRead?: number;
		cacheWrite?: number;
	};
};

type ModelPricing = {
	inputPerMillion: number;
	outputPerMillion: number;
	estimatedTokens: boolean;
};

let liveModel: LiveModelLike | undefined;

function normalizeTokenText(text: string | undefined | null): string {
	return (text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function isFiniteTokenCount(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isGpt5Model(model: LiveModelLike | undefined): boolean {
	return typeof model?.id === "string" && /^gpt-5(?:$|[-.])/i.test(model.id);
}

function getModelPricing(model: LiveModelLike | undefined): ModelPricing | undefined {
	const inputPerMillion = model?.cost?.input;
	const outputPerMillion = model?.cost?.output;
	if (typeof inputPerMillion !== "number" || !Number.isFinite(inputPerMillion)) return undefined;
	if (typeof outputPerMillion !== "number" || !Number.isFinite(outputPerMillion)) return undefined;
	return {
		inputPerMillion,
		outputPerMillion,
		estimatedTokens: !isGpt5Model(model),
	};
}

function estimatePreviewCost(tokens: TokenPreviewUsage | undefined, model: LiveModelLike | undefined): number | undefined {
	if (!tokens) return undefined;
	const pricing = getModelPricing(model);
	if (!pricing) return undefined;

	const readCost = isFiniteTokenCount(tokens.readTokens)
		? (tokens.readTokens / 1_000_000) * pricing.inputPerMillion
		: 0;
	const writeCost = isFiniteTokenCount(tokens.writeTokens)
		? (tokens.writeTokens / 1_000_000) * pricing.outputPerMillion
		: 0;
	const total = readCost + writeCost;
	return total > 0 ? total : undefined;
}

function formatUsdEstimate(value: number): string {
	if (value >= 0.01) return `$${value.toFixed(2)}`;
	if (value >= 0.001) return `$${value.toFixed(3)}`;
	if (value >= 0.0001) return `$${value.toFixed(4)}`;
	return `$${value.toFixed(5)}`;
}

export function setLivePreviewModel(model: LiveModelLike | undefined): void {
	liveModel = model
		? {
				provider: model.provider,
				id: model.id,
				name: model.name,
				cost: model.cost
					? {
							input: model.cost.input,
							output: model.cost.output,
							cacheRead: model.cost.cacheRead,
							cacheWrite: model.cost.cacheWrite,
						}
					: undefined,
			}
		: undefined;
}

export function countPreviewTokens(text: string | undefined | null): number | undefined {
	const normalized = normalizeTokenText(text);
	if (!normalized) return undefined;
	return encoder.encode(normalized).length;
}

export function sumPreviewTokens(parts: Array<string | undefined | null>): number | undefined {
	let total = 0;
	let found = false;

	for (const part of parts) {
		const count = countPreviewTokens(part);
		if (count === undefined) continue;
		total += count;
		found = true;
	}

	return found ? total : undefined;
}

export function formatPreviewTokenLabels(tokens: TokenPreviewUsage | undefined): SummaryToken[] {
	if (!tokens) return [];

	const labels: SummaryToken[] = [];
	const estimatedSuffix = isGpt5Model(liveModel) ? "" : " (est)";
	if (isFiniteTokenCount(tokens.writeTokens)) {
		labels.push({ text: `↑ ${tokens.writeTokens} tok${estimatedSuffix}`, tone: "accent" });
	}
	if (isFiniteTokenCount(tokens.readTokens)) {
		labels.push({ text: `↓ ${tokens.readTokens} tok${estimatedSuffix}`, tone: "muted" });
	}

	const cost = estimatePreviewCost(tokens, liveModel);
	if (typeof cost === "number") {
		labels.push({ text: `~${formatUsdEstimate(cost)}`, tone: "dim" });
	}

	return labels;
}
