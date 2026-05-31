# xc-mcp bridge

Bridges a trimmed xc-mcp toolset into Pi for Xcode and macOS UI triage.

## What it exposes

This extension auto-activates in Xcode repos and keeps the surface area focused on:

- Xcode project discovery and session defaults
- macOS build / run / test helpers
- macOS screenshots
- macOS Accessibility-based UI automation (`interact_*`)
- build/log inspection helpers

It intentionally does **not** mirror the full xc-mcp catalog into Pi.

## Requirements

- `xc-mcp` installed, preferably via Homebrew:
  - `/opt/homebrew/opt/xc-mcp/bin/xc-mcp`
  - `/usr/local/opt/xc-mcp/bin/xc-mcp`
- Or a local source build at:
  - `~/Developer/mcp/xc-mcp/.build/release/xc-mcp`

## Commands

- `/xc-mcp status`
- `/xc-mcp auto`
- `/xc-mcp on`
- `/xc-mcp off`
- `/xc-mcp reload`

## Permissions

For macOS UI triage, the parent app running Pi needs the usual macOS permissions:

- **Accessibility** for `interact_*`
- **Screen Recording** for `screenshot_mac_window`

Grant them to your terminal / Pi host app in System Settings > Privacy & Security.
