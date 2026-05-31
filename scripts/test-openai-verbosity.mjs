#!/usr/bin/env node

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";

const cwd = process.cwd();
const defaultQuestion = [
	"You are advising a senior TypeScript engineer.",
	"Design a small diff engine that compares two arrays of objects sorted by id and produces insert, update, and delete operations.",
	"Requirements:",
	"- Minimize allocations and avoid O(n^2) behavior.",
	"- Handle duplicate ids defensively and explain the failure mode you would choose.",
	"- Preserve stable ordering in the generated operations.",
	"- Include production-quality TypeScript code.",
	"- Include a short test strategy with concrete edge cases.",
	"- Explain tradeoffs and complexity.",
].join("\n");

function parseArgs(argv) {
	const options = {
		piCommand: process.env.PI_BIN || "pi",
		provider: process.env.PI_VERBOSITY_TEST_PROVIDER || "openai",
		model: process.env.PI_VERBOSITY_TEST_MODEL,
		thinking: process.env.PI_VERBOSITY_TEST_THINKING || "minimal",
		question: process.env.PI_VERBOSITY_TEST_QUESTION || defaultQuestion,
		outputDir: process.env.PI_VERBOSITY_TEST_OUTPUT_DIR,
	};

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if ((arg === "--pi" || arg === "--pi-command") && argv[i + 1]) {
			options.piCommand = argv[++i];
		} else if (arg === "--provider" && argv[i + 1]) {
			options.provider = argv[++i];
		} else if (arg === "--model" && argv[i + 1]) {
			options.model = argv[++i];
		} else if (arg === "--thinking" && argv[i + 1]) {
			options.thinking = argv[++i];
		} else if (arg === "--question" && argv[i + 1]) {
			options.question = argv[++i];
		} else if (arg === "--question-file" && argv[i + 1]) {
			options.question = readFileSync(resolve(argv[++i]), "utf8");
		} else if (arg === "--output-dir" && argv[i + 1]) {
			options.outputDir = argv[++i];
		} else if (arg === "--help" || arg === "-h") {
			printHelp();
			process.exit(0);
		}
	}

	if (!options.model) {
		console.error("Missing --model (or PI_VERBOSITY_TEST_MODEL env var). Use a GPT-5/OpenAI model that supports verbosity.");
		process.exit(1);
	}

	return options;
}

function printHelp() {
	console.log(`Usage: node scripts/test-openai-verbosity.mjs --model <model> [options]

Options:
  --pi, --pi-command <cmd>   Pi executable to run (default: pi)
  --provider <provider>      Provider name (default: openai)
  --model <model>            Model id to test
  --thinking <level>         Thinking level for all runs (default: minimal)
  --question <text>          Override the built-in comparison question
  --question-file <path>     Read the question from a file
  --output-dir <dir>         Directory for artifacts

Environment shortcuts:
  PI_BIN
  PI_VERBOSITY_TEST_PROVIDER
  PI_VERBOSITY_TEST_MODEL
  PI_VERBOSITY_TEST_THINKING
  PI_VERBOSITY_TEST_QUESTION
  PI_VERBOSITY_TEST_OUTPUT_DIR
`);
}

function slugify(value) {
	return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 60);
}

function ensureDir(path) {
	mkdirSync(path, { recursive: true });
	return path;
}

function countWords(text) {
	const matches = text.trim().match(/\S+/g);
	return matches ? matches.length : 0;
}

function summarizeText(text) {
	return {
		chars: text.length,
		words: countWords(text),
		lines: text.length === 0 ? 0 : text.split(/\r?\n/).length,
	};
}

function readJsonLines(path) {
	const raw = readFileSync(path, "utf8").trim();
	if (!raw) return [];
	return raw
		.split(/\r?\n/)
		.filter(Boolean)
		.map((line) => JSON.parse(line));
}

function runCase({ name, verbosityFlag, options, outputDir }) {
	const payloadLog = join(outputDir, `${name}.payload.jsonl`);
	const stdoutFile = join(outputDir, `${name}.stdout.txt`);
	const stderrFile = join(outputDir, `${name}.stderr.txt`);
	const captureExtension = resolve("scripts/openai-request-capture.ts");
	const verbosityExtension = "/Users/daniel/.pi/agent/extensions/openai-verbosity.ts";

	const args = [
		"-p",
		"--no-session",
		"--no-tools",
		"--no-skills",
		"--no-prompt-templates",
		"--no-context-files",
		"--no-extensions",
		"--provider",
		options.provider,
		"--model",
		options.model,
		"--thinking",
		options.thinking,
	];

	if (verbosityFlag) {
		args.push("-e", verbosityExtension, "--openai-verbosity", verbosityFlag);
	}

	args.push("-e", captureExtension);

	args.push(options.question);

	const result = spawnSync(options.piCommand, args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			PI_OPENAI_PAYLOAD_LOG: payloadLog,
		},
		maxBuffer: 10 * 1024 * 1024,
	});

	writeFileSync(stdoutFile, result.stdout ?? "");
	writeFileSync(stderrFile, result.stderr ?? "");

	const payloadEntries = readJsonLines(payloadLog);
	const lastPayload = payloadEntries.at(-1) ?? null;
	const stdoutSummary = summarizeText(result.stdout ?? "");

	return {
		name,
		verbosityFlag: verbosityFlag ?? "none",
		exitCode: result.status,
		stdoutFile,
		stderrFile,
		payloadLog,
		stdout: result.stdout ?? "",
		stderr: result.stderr ?? "",
		stdoutSummary,
		payloadEntries,
		lastPayload,
	};
}

function providerExpectation(payload) {
	if (!payload) return "no payload captured";
	if (payload.api === "openai-responses" || payload.api === "openai-codex-responses") {
		if (payload.textVerbosity && payload.topLevelVerbosity == null) return "PASS: text.verbosity present, no top-level verbosity";
		return "FAIL: expected text.verbosity without top-level verbosity for Responses API";
	}
	if (payload.topLevelVerbosity) return "PASS: top-level verbosity present for non-Responses API";
	return "INFO: no verbosity field captured (likely baseline run or unsupported model)";
}

function buildReport(options, cases) {
	const lines = [];
	lines.push("# OpenAI verbosity comparison");
	lines.push("");
	lines.push(`- Provider: ${options.provider}`);
	lines.push(`- Model: ${options.model}`);
	lines.push(`- Thinking: ${options.thinking}`);
	lines.push("");
	lines.push("## Prompt");
	lines.push("");
	lines.push("```text");
	lines.push(options.question.trim());
	lines.push("```");
	lines.push("");
	lines.push("## Summary");
	lines.push("");
	lines.push("| Case | Exit | API | top-level verbosity | text.verbosity | chars | words | lines | Payload check |");
	lines.push("| --- | ---: | --- | --- | --- | ---: | ---: | ---: | --- |");
	for (const item of cases) {
		const payload = item.lastPayload;
		lines.push(
			`| ${item.name} | ${item.exitCode ?? "null"} | ${payload?.api ?? "n/a"} | ${payload?.topLevelVerbosity ?? "-"} | ${payload?.textVerbosity ?? "-"} | ${item.stdoutSummary.chars} | ${item.stdoutSummary.words} | ${item.stdoutSummary.lines} | ${providerExpectation(payload)} |`,
		);
	}
	lines.push("");

	for (const item of cases) {
		lines.push(`## ${item.name}`);
		lines.push("");
		lines.push(`- Verbosity flag: ${item.verbosityFlag}`);
		lines.push(`- Exit code: ${item.exitCode ?? "null"}`);
		lines.push(`- Payload log: ${item.payloadLog}`);
		lines.push(`- Stdout: ${item.stdoutFile}`);
		lines.push(`- Stderr: ${item.stderrFile}`);
		lines.push(`- Payload check: ${providerExpectation(item.lastPayload)}`);
		lines.push("");
		if (item.lastPayload) {
			lines.push("```json");
			lines.push(JSON.stringify(item.lastPayload, null, 2));
			lines.push("```");
			lines.push("");
		}
		lines.push("```text");
		lines.push(item.stdout.trim() || "<empty stdout>");
		lines.push("```");
		lines.push("");
		if (item.stderr.trim()) {
			lines.push("```text");
			lines.push(item.stderr.trim());
			lines.push("```");
			lines.push("");
		}
	}

	return `${lines.join("\n")}\n`;
}

const options = parseArgs(process.argv.slice(2));
const timestamp = new Date().toISOString().replace(/[:]/g, "-");
const outputDir = ensureDir(resolve(options.outputDir ?? join(".tmp", "openai-verbosity-test", `${timestamp}-${slugify(options.model)}`)));

console.log(`Writing artifacts to ${outputDir}`);

const cases = [
	runCase({ name: "baseline", verbosityFlag: undefined, options, outputDir }),
	runCase({ name: "low", verbosityFlag: "low", options, outputDir }),
	runCase({ name: "high", verbosityFlag: "high", options, outputDir }),
];

const report = buildReport(options, cases);
const reportPath = join(outputDir, "report.md");
writeFileSync(reportPath, report);

console.log(`Report: ${reportPath}`);
for (const item of cases) {
	console.log(`${item.name.padEnd(8)} exit=${String(item.exitCode ?? "null").padEnd(4)} chars=${String(item.stdoutSummary.chars).padEnd(6)} words=${String(item.stdoutSummary.words).padEnd(6)} api=${item.lastPayload?.api ?? "n/a"} top=${item.lastPayload?.topLevelVerbosity ?? "-"} text=${item.lastPayload?.textVerbosity ?? "-"}`);
}
