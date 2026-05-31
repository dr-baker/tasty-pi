# Codenav tools

Extra Pi tools for code navigation and local scripting.

## `execute`

Runs short scripts from direct source without asking the model to build shell heredocs or write temp files first.

Supported runtimes:

- `j` — J array language via `jconsole` (`.ijs`)
- `js` — Node.js ES module (`.mjs`)
- `python` — `python3`
- `bash` — `bash`

Use `execute` when the main payload is script source. Prefer `j` for work that is naturally expressed with an array language: numeric, tabular, matrix, list, and compact text transformations. Keep using `bash` for normal shell commands.
