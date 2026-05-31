import {
	createBashToolDefinition,
	createEditToolDefinition,
	createFindToolDefinition,
	createLsToolDefinition,
	createReadToolDefinition,
	createWriteToolDefinition,
} from "@mariozechner/pi-coding-agent";
import { summarizeBuiltinCall, summarizeBuiltinResult } from "./builtin-summary.ts";
import type { ToolAdapter } from "./types.ts";

export const toolAdapters: ToolAdapter[] = [
	{
		name: "read",
		progressLabel: "Reading",
		createToolDefinition: (cwd) => createReadToolDefinition(cwd),
		normalizeCall(args) {
			return summarizeBuiltinCall("read", args);
		},
		normalizeResult(input) {
			return summarizeBuiltinResult("read", input);
		},
	},
	{
		name: "bash",
		progressLabel: "Running",
		defaultSettings: { direction: "tail" },
		createToolDefinition: (cwd) => createBashToolDefinition(cwd),
		normalizeCall(args) {
			return summarizeBuiltinCall("bash", args);
		},
		normalizeResult(input) {
			return summarizeBuiltinResult("bash", input);
		},
	},
	{
		name: "edit",
		progressLabel: "Editing",
		createToolDefinition: (cwd) => createEditToolDefinition(cwd),
		normalizeCall(args) {
			return summarizeBuiltinCall("edit", args);
		},
		normalizeResult(input) {
			return summarizeBuiltinResult("edit", input);
		},
	},
	{
		name: "write",
		progressLabel: "Writing",
		createToolDefinition: (cwd) => createWriteToolDefinition(cwd),
		normalizeCall(args) {
			return summarizeBuiltinCall("write", args);
		},
		normalizeResult(input) {
			return summarizeBuiltinResult("write", input);
		},
	},
	{
		name: "find",
		progressLabel: "Finding",
		createToolDefinition: (cwd) => createFindToolDefinition(cwd),
		normalizeCall(args) {
			return summarizeBuiltinCall("find", args);
		},
		normalizeResult(input) {
			return summarizeBuiltinResult("find", input);
		},
	},
	{
		name: "ls",
		progressLabel: "Listing",
		createToolDefinition: (cwd) => createLsToolDefinition(cwd),
		normalizeCall(args) {
			return summarizeBuiltinCall("ls", args);
		},
		normalizeResult(input) {
			return summarizeBuiltinResult("ls", input);
		},
	},
];
