# tool-preview

Compact tool rendering and shell styling for Pi.

This extension now also adds lightweight `o200k_base` token counts for preview summaries. It shows:

- `↑ … tok` for model-authored payload sent into a tool call
- `↓ … tok` for text content returned by the tool
- `~$…` as a rough GPT-5.4-style cost estimate for that previewed payload

## Tools

Current special-case overrides in this package:

- `read`
- `bash`
- `edit`
- `write`
- `find`
- `ls`
- `subagent` preview patch when that tool is installed

Notes:

- Tools without a custom adapter now inherit the same generic house-style preview automatically.
- `grep` may be handled by `grep-rg` instead of this extension.
- The `subagent` patch only changes the interactive TUI preview. It does not replace the tool implementation.

## Commands

- `/tool-preview-path`
- `/tool-preview-reload`
- `/tool-shell-path`
- `/tool-shell-reload`

## Config

Config file:

`~/.pi/agent/tool-preview-lengths.yaml`

Supported settings:

- `collapsedLines`
- `expandedLines`
- `commandMaxChars`
- `direction` (`head` or `tail`)

You can also set per-tool limits for `subagent`:

```yaml
tools:
  subagent:
    collapsedLines: 6
    expandedLines: 24
    direction: tail
```

Shell config file:

`~/.pi/agent/tool-shell.yaml`

Supported shell settings:

- `paddingX`
- `paddingY`
- `outerSpacing`
- `pendingBg`
- `successBg`
- `errorBg`

Background settings accept:

- `default`
- `none`
- `selectedBg`
- `userMessageBg`
- `customMessageBg`
- `toolPendingBg`
- `toolSuccessBg`
- `toolErrorBg`

Shell example:

```yaml
defaults:
  paddingX: 0
  paddingY: 0
  outerSpacing: 0

tools:
  bash:
    outerSpacing: 1
    pendingBg: toolPendingBg
    successBg: customMessageBg
```

Notes on token counting:

- Counts use `js-tiktoken/lite` with the `o200k_base` encoding.
- If the live Pi model is a GPT-5 model, token labels are shown normally.
- If the live Pi model is not a GPT-5 model, token labels add `(est)` to show the tokenizer is only an estimate.
- `↑` token counts intentionally focus on content the model emitted, not wrapper fields from the harness.
- `↓` token counts are based on the text payload returned by the tool after stripping the trailing Pi truncation notice block.
- Cost estimates show whenever Pi exposes `ctx.model.cost.input` and `ctx.model.cost.output` for the live model.
- If the live model is not GPT-5, only the token labels add `(est)`; the price stays plain whenever Pi exposes cost values.

Example:

```yaml
defaults:
  collapsedLines: 0
  commandMaxChars: 1000000

tools:
  bash:
    direction: tail
    expandedLines: 30
```

Reload in Pi with:

```text
/reload
```
