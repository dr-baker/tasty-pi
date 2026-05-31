import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const here = dirname(fileURLToPath(import.meta.url));
const defaultCommitSkill = join(here, "..", "skills", "commit-style", "SKILL.md");

export const COMMIT_AGENT_CONFIG_PATH = join(homedir(), ".pi", "agent", "commit-agent.yaml");

type CommitAgentConfig = {
	model: {
		provider: string;
		name: string;
		thinking: "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
	};
	commitSkillPath: string;
	noSession: boolean;
	noExtensions: boolean;
};

const defaultConfig: CommitAgentConfig = {
	model: {
		provider: "openai-codex",
		name: "gpt-5.4-mini",
		thinking: "low",
	},
	commitSkillPath: defaultCommitSkill,
	noSession: true,
	noExtensions: true,
};

const prompt = `Use the commit-style skill.

Inspect the current git diff, split independent changes into separate commits, write Daniel-style commit messages, and make the commits. Print the commit groups before committing, then print the final status and commits created.`;

function stringValue(value: unknown, fallback: string): string {
	return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function boolValue(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function thinkingValue(value: unknown, fallback: CommitAgentConfig["model"]["thinking"]): CommitAgentConfig["model"]["thinking"] {
	return value === "off" || value === "minimal" || value === "low" || value === "medium" || value === "high" || value === "xhigh"
		? value
		: fallback;
}

function resolveConfigPath(path: string, cwd: string): string {
	if (path.startsWith("~/")) return join(homedir(), path.slice(2));
	return isAbsolute(path) ? path : resolve(cwd, path);
}

function loadConfig(cwd: string): { config: CommitAgentConfig; error?: string } {
	if (!existsSync(COMMIT_AGENT_CONFIG_PATH)) return { config: defaultConfig };

	try {
		const parsed = YAML.parse(readFileSync(COMMIT_AGENT_CONFIG_PATH, "utf8"));
		const raw = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
		const rawModel = raw.model && typeof raw.model === "object" ? (raw.model as Record<string, unknown>) : {};

		return {
			config: {
				model: {
					provider: stringValue(rawModel.provider, defaultConfig.model.provider),
					name: stringValue(rawModel.name ?? rawModel.model, defaultConfig.model.name),
					thinking: thinkingValue(rawModel.thinking, defaultConfig.model.thinking),
				},
				commitSkillPath: resolveConfigPath(stringValue(raw.commitSkillPath ?? raw.commit_skill_path, defaultConfig.commitSkillPath), cwd),
				noSession: boolValue(raw.noSession ?? raw.no_session, defaultConfig.noSession),
				noExtensions: boolValue(raw.noExtensions ?? raw.no_extensions, defaultConfig.noExtensions),
			},
		};
	} catch (error) {
		return { config: defaultConfig, error: error instanceof Error ? error.message : String(error) };
	}
}

export default function commitAgent(pi: ExtensionAPI) {
	pi.registerCommand("commit-agent", {
		description: "Run a focused commit-writing Pi subprocess",
		handler: async (_args, ctx) => {
			await ctx.waitForIdle();

			const { config, error } = loadConfig(ctx.cwd);
			if (error) ctx.ui.notify(`Commit agent config failed, using defaults: ${error}`, "warning");
			ctx.ui.notify("Running commit agent…", "info");

			const args = ["--print", "--mode", "text"];
			if (config.noExtensions) args.push("--no-extensions");
			if (config.noSession) args.push("--no-session");
			args.push(
				"--provider",
				config.model.provider,
				"--model",
				config.model.name,
				"--thinking",
				config.model.thinking,
				"--skill",
				config.commitSkillPath,
				prompt,
			);

			const result = await pi.exec("pi", args, { cwd: ctx.cwd, timeout: 10 * 60 * 1000 });

			const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
			if (output) {
				console.log(output);
				pi.sendMessage({ customType: "commit-agent", content: output, display: true });
			}
			ctx.ui.notify(result.code === 0 ? "Commit agent finished" : `Commit agent failed (${result.code})`, result.code === 0 ? "info" : "error");
		},
	});

	pi.registerCommand("commit-agent-config", {
		description: "Show the commit agent config path",
		handler: async (_args, ctx) => {
			ctx.ui.notify(`Commit agent config: ${COMMIT_AGENT_CONFIG_PATH}`, "info");
		},
	});
}
