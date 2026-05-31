import type { ExtensionAPI, ExtensionContext } from "@mariozechner/pi-coding-agent";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Type } from "typebox";
import { access, readdir } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { dirname } from "node:path";

const MODE_ENTRY = "xc-mcp-mode";
const DEFAULT_MODE: BridgeMode = "auto";
const DISABLED_WORKFLOWS = [
  "project",
  "simulator",
  "device",
  "logging",
  "uiAutomation",
  "swiftPackage",
  "instruments",
  "utility",
  "debug",
] as const;
const ACTIVE_TOOL_NAMES = [
  "set_session_defaults",
  "show_session_defaults",
  "clear_session_defaults",
  "sync_xcode_defaults",
  "discover_projs",
  "list_schemes",
  "show_build_settings",
  "get_mac_bundle_id",
  "build_macos",
  "build_run_macos",
  "launch_mac_app",
  "stop_mac_app",
  "get_mac_app_path",
  "test_macos",
  "show_build_log",
  "show_mac_log",
  "screenshot_mac_window",
  "interact_ui_tree",
  "interact_click",
  "interact_set_value",
  "interact_get_value",
  "interact_menu",
  "interact_focus",
  "interact_key",
  "interact_find",
] as const;
const ACTIVE_TOOL_NAME_SET = new Set<string>(ACTIVE_TOOL_NAMES);
const XCODE_ROOT_MARKERS = [".xcodeproj", ".xcworkspace"];
const BINARY_CANDIDATES = [
  "/opt/homebrew/opt/xc-mcp/bin/xc-mcp",
  "/usr/local/opt/xc-mcp/bin/xc-mcp",
  "/Users/daniel/Developer/mcp/xc-mcp/.build/release/xc-mcp",
] as const;

type BridgeMode = "auto" | "on" | "off";

type ModeEntry = {
  mode?: BridgeMode;
};

type MCPTextContent = {
  type: "text";
  text: string;
};

type MCPImageContent = {
  type: "image";
  data: string;
  mimeType: string;
};

type MCPContent = MCPTextContent | MCPImageContent | Record<string, unknown>;

type MCPTool = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
};

type MCPToolResult = {
  content?: MCPContent[];
  isError?: boolean;
  structuredContent?: unknown;
  [key: string]: unknown;
};

class XcMcpBridge {
  private client?: Client;
  private transport?: StdioClientTransport;
  private toolMap = new Map<string, MCPTool>();

  constructor(
    readonly binaryPath: string,
    readonly cwd: string,
  ) {}

  async connect() {
    if (this.client && this.transport) return;

    const client = new Client({
      name: "pi-xc-mcp-bridge",
      version: "0.1.0",
    });

    const transport = new StdioClientTransport({
      command: this.binaryPath,
      cwd: this.cwd,
      stderr: "pipe",
    });

    transport.stderr?.on?.("data", () => {
      // Intentionally ignored. xc-mcp logs notices like EOF on clean shutdown.
    });

    transport.onclose = () => {
      this.client = undefined;
      this.transport = undefined;
      this.toolMap.clear();
    };

    await client.connect(transport);

    await client.callTool({
      name: "manage_workflows",
      arguments: {
        action: "disable",
        workflows: [...DISABLED_WORKFLOWS],
      },
    });

    const result = await client.listTools();
    this.toolMap = new Map(result.tools.map((tool) => [tool.name, tool as MCPTool]));
    this.client = client;
    this.transport = transport;
  }

  async close() {
    await this.transport?.close();
    this.client = undefined;
    this.transport = undefined;
    this.toolMap.clear();
  }

  async listTools(): Promise<MCPTool[]> {
    await this.connect();
    return [...this.toolMap.values()];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<MCPToolResult> {
    await this.connect();
    if (!this.client) {
      throw new Error("xc-mcp bridge is not connected");
    }
    return (await this.client.callTool({ name, arguments: args })) as MCPToolResult;
  }
}

function describeMode(mode: BridgeMode): string {
  switch (mode) {
    case "auto":
      return "auto";
    case "on":
      return "forced on";
    case "off":
      return "off";
  }
}

function firstText(content: MCPContent[] | undefined): string {
  if (!content?.length) return "xc-mcp returned no content.";
  const textParts = content
    .filter((item): item is MCPTextContent => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text.trim())
    .filter(Boolean);
  if (textParts.length > 0) return textParts.join("\n\n");
  return JSON.stringify(content, null, 2);
}

function convertContent(content: MCPContent[] | undefined): Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }> {
  if (!content?.length) {
    return [{ type: "text", text: "xc-mcp returned no content." }];
  }

  const mapped = content.flatMap((item) => {
    if (item.type === "text" && typeof item.text === "string") {
      return [{ type: "text" as const, text: item.text }];
    }
    if (
      item.type === "image" &&
      typeof item.data === "string" &&
      typeof item.mimeType === "string"
    ) {
      return [{ type: "image" as const, data: item.data, mimeType: item.mimeType }];
    }
    return [{ type: "text" as const, text: JSON.stringify(item, null, 2) }];
  });

  return mapped.length > 0 ? mapped : [{ type: "text", text: "xc-mcp returned no displayable content." }];
}

async function canExecute(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function resolveBinaryPath(): Promise<string | undefined> {
  for (const candidate of BINARY_CANDIDATES) {
    if (await canExecute(candidate)) return candidate;
  }
  return undefined;
}

async function findXcodeRoot(start: string): Promise<string | undefined> {
  let current = start;

  while (true) {
    try {
      const entries = await readdir(current, { withFileTypes: true });
      if (
        entries.some(
          (entry) => entry.isDirectory() && XCODE_ROOT_MARKERS.some((suffix) => entry.name.endsWith(suffix)),
        )
      ) {
        return current;
      }
    } catch {
      return undefined;
    }

    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function restoreMode(ctx: ExtensionContext): BridgeMode {
  let mode: BridgeMode = DEFAULT_MODE;

  for (const entry of ctx.sessionManager.getBranch()) {
    if (entry.type !== "custom" || entry.customType !== MODE_ENTRY) continue;
    const data = entry.data as ModeEntry | undefined;
    if (data?.mode === "auto" || data?.mode === "on" || data?.mode === "off") {
      mode = data.mode;
    }
  }

  return mode;
}

function persistMode(pi: ExtensionAPI, mode: BridgeMode) {
  pi.appendEntry<ModeEntry>(MODE_ENTRY, { mode });
}

export default function xcMcpExtension(pi: ExtensionAPI) {
  let mode: BridgeMode = DEFAULT_MODE;
  let bridge: XcMcpBridge | undefined;
  let xcodeRoot: string | undefined;
  let binaryPath: string | undefined;
  let lastError: string | undefined;
  const registeredToolNames = new Set<string>();

  const shouldEnable = () => mode === "on" || (mode === "auto" && Boolean(xcodeRoot));

  const deactivateBridgeTools = () => {
    const next = new Set(pi.getActiveTools());
    for (const name of ACTIVE_TOOL_NAMES) next.delete(name);
    pi.setActiveTools([...next]);
  };

  const activateBridgeTools = () => {
    const next = new Set(pi.getActiveTools());
    for (const name of ACTIVE_TOOL_NAMES) {
      if (registeredToolNames.has(name)) next.add(name);
    }
    pi.setActiveTools([...next]);
  };

  const syncActiveTools = () => {
    if (shouldEnable()) {
      activateBridgeTools();
    } else {
      deactivateBridgeTools();
    }
  };

  const ensureBridge = async (ctx: ExtensionContext): Promise<XcMcpBridge> => {
    binaryPath ??= await resolveBinaryPath();
    if (!binaryPath) {
      throw new Error(
        "xc-mcp binary not found. Install with `brew install xc-mcp` or build /Users/daniel/Developer/mcp/xc-mcp.",
      );
    }

    xcodeRoot = await findXcodeRoot(ctx.cwd);
    const effectiveCwd = xcodeRoot ?? ctx.cwd;

    if (!bridge || bridge.binaryPath !== binaryPath || bridge.cwd !== effectiveCwd) {
      await bridge?.close();
      bridge = new XcMcpBridge(binaryPath, effectiveCwd);
    }

    await bridge.connect();
    lastError = undefined;
    return bridge;
  };

  const registerBridgeTools = async (ctx: ExtensionContext) => {
    const currentBridge = await ensureBridge(ctx);
    const tools = await currentBridge.listTools();

    for (const tool of tools) {
      if (!ACTIVE_TOOL_NAME_SET.has(tool.name) || registeredToolNames.has(tool.name)) continue;

      const inputSchema =
        tool.inputSchema && typeof tool.inputSchema === "object"
          ? tool.inputSchema
          : { type: "object", properties: {} };

      registeredToolNames.add(tool.name);
      pi.registerTool({
        name: tool.name,
        label: tool.name,
        description: tool.description ?? `xc-mcp tool: ${tool.name}`,
        promptSnippet: tool.description ?? `xc-mcp tool: ${tool.name}`,
        parameters: Type.Unsafe(inputSchema),
        async execute(_toolCallId, params, _signal, _onUpdate, toolCtx) {
          const liveBridge = await ensureBridge(toolCtx);
          const result = await liveBridge.callTool(tool.name, params as Record<string, unknown>);
          if (result.isError) {
            throw new Error(firstText(result.content));
          }
          return {
            content: convertContent(result.content),
            details: { structuredContent: result.structuredContent },
          };
        },
      });
    }
  };

  const refresh = async (ctx: ExtensionContext) => {
    xcodeRoot = await findXcodeRoot(ctx.cwd);

    if (!shouldEnable()) {
      syncActiveTools();
      return;
    }

    try {
      await registerBridgeTools(ctx);
      syncActiveTools();
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      deactivateBridgeTools();
      ctx.ui.notify(`xc-mcp unavailable: ${lastError}`, "warning");
    }
  };

  const statusSummary = () => {
    const lines = [
      `mode: ${describeMode(mode)}`,
      `binary: ${binaryPath ?? "not found"}`,
      `xcode root: ${xcodeRoot ?? "not detected"}`,
      `registered tools: ${registeredToolNames.size}`,
      `active: ${shouldEnable() ? "yes" : "no"}`,
    ];

    if (lastError) lines.push(`last error: ${lastError}`);
    return lines.join(" | ");
  };

  pi.registerCommand("xc-mcp", {
    description: "Show or change xc-mcp bridge mode: /xc-mcp [status|auto|on|off|reload]",
    handler: async (args, ctx) => {
      const action = (args || "status").trim() || "status";

      if (action === "status") {
        await refresh(ctx);
        ctx.ui.notify(statusSummary(), "info");
        return;
      }

      if (action === "reload") {
        await bridge?.close();
        bridge = undefined;
        registeredToolNames.clear();
        await refresh(ctx);
        ctx.ui.notify(`xc-mcp reloaded — ${statusSummary()}`, "info");
        return;
      }

      if (action === "auto" || action === "on" || action === "off") {
        mode = action;
        persistMode(pi, mode);
        await refresh(ctx);
        ctx.ui.notify(`xc-mcp mode set to ${describeMode(mode)} — ${statusSummary()}`, "info");
        return;
      }

      ctx.ui.notify("Usage: /xc-mcp [status|auto|on|off|reload]", "warning");
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    mode = restoreMode(ctx);
    await refresh(ctx);
  });

  pi.on("session_tree", async (_event, ctx) => {
    mode = restoreMode(ctx);
    await refresh(ctx);
  });

  pi.on("session_shutdown", async () => {
    await bridge?.close();
    bridge = undefined;
  });

  pi.on("before_agent_start", async (event) => {
    if (!shouldEnable() || registeredToolNames.size === 0) return;
    return {
      systemPrompt:
        `${event.systemPrompt}\n\n` +
        "When working with Xcode builds or macOS UI triage, prefer the active xc-mcp tools over raw bash when a matching xc-mcp tool exists.",
    };
  });
}
