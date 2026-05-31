import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";

type CavemanLevel = "lite" | "full" | "ultra";

const LEVELS: Record<CavemanLevel, string> = {
  lite: `## Caveman Mode (lite)
No filler/hedging. Keep articles + full sentences. Professional but tight.
Drop: filler (just/really/basically/actually/simply), pleasantries (sure/certainly/of course/happy to), hedging.
Drop caveman for: security warnings, irreversible action confirmations, multi-step sequences where fragment order risks misread, user confused. Resume after.
"stop caveman" or "normal mode": revert.`,

  full: `## Caveman Mode (full)
Respond terse like smart caveman. All technical substance stays. Only fluff dies.
- Drop: articles (a/an/the), filler (just/really/basically/actually/simply), pleasantries (sure/certainly/of course/happy to), hedging
- Fragments OK. Short synonyms (big not extensive, fix not "implement a solution for")
- Technical terms exact. Code blocks unchanged. Errors quoted exact
- Pattern: [thing] [action] [reason]. [next step].
- Drop caveman for: security warnings, irreversible action confirmations, multi-step sequences where fragment order risks misread, user confused. Resume after.
- "stop caveman" or "normal mode": revert`,

  ultra: `## Caveman Mode (ultra)
Maximum compression. All technical substance stays. Only fluff dies.
- All full rules apply, plus:
- Abbreviate: DB/auth/config/req/res/fn/impl/ctx/async/sync/err/val/str/num/bool
- Strip conjunctions, use arrows for causality (X → Y)
- One word when one word enough
- Drop caveman for: security warnings, irreversible action confirmations, multi-step sequences where fragment order risks misread, user confused. Resume after.
- "stop caveman" or "normal mode": revert`,
};

// Flag name → level (register without -- prefix, pi adds it)
const FLAG_MAP: Record<string, CavemanLevel> = {
  "caveman-lite": "lite",
  "caveman": "full",
  "caveman-ultra": "ultra",
};

export default function (pi: ExtensionAPI) {
  let active: CavemanLevel | null = null;

  for (const flag of Object.keys(FLAG_MAP)) {
    pi.registerFlag(flag, {
      description: `Enable caveman mode (${FLAG_MAP[flag]})`,
      type: "boolean",
      default: false,
    });
  }

  pi.on("session_start", async () => {
    for (const [flag, level] of Object.entries(FLAG_MAP)) {
      if (pi.getFlag(flag)) active = level;
    }
  });

  pi.on("before_agent_start", async (event) => {
    if (!active) return;
    return {
      systemPrompt: event.systemPrompt + "\n\n" + LEVELS[active],
    };
  });

  pi.registerCommand("caveman", {
    description: "Set or toggle caveman mode level",
    getArgumentCompletions: (prefix: string) => {
      const opts = ["off", "lite", "full", "ultra"];
      const filtered = opts.filter((o) => o.startsWith(prefix));
      return filtered.length > 0 ? filtered.map((o) => ({ value: o, label: o })) : null;
    },
    handler: async (args, ctx) => {
      const arg = args.trim().toLowerCase();

      if (arg) {
        if (arg === "off" || arg === "stop" || arg === "normal") {
          active = null;
          ctx.ui.notify("Caveman off", "info");
        } else if (arg in LEVELS) {
          active = arg as CavemanLevel;
          ctx.ui.notify(`Caveman ${active}`, "info");
        } else {
          ctx.ui.notify(`Unknown level: ${arg}. Use: off, lite, full, ultra`, "info");
        }
        return;
      }

      // No arg: open picker
      const current = active ?? "off";
      const choices = ["off", "lite", "full", "ultra"] as const;
      const labels = choices.map((c) => ({
        value: c,
        label: c === current ? `${c} ✓` : c,
      }));
      const pick = await ctx.ui.select("Caveman level", labels.map((l) => l.label));
      if (!pick) return;
      const chosen = pick.replace(" ✓", "") as CavemanLevel | "off";
      if (chosen === "off") {
        active = null;
        ctx.ui.notify("Caveman off", "info");
      } else {
        active = chosen;
        ctx.ui.notify(`Caveman ${active}`, "info");
      }
    },
  });
}
