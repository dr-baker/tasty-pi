# Caveman Extension

Distilled from the [caveman skill](https://github.com/nicepkg/caveman) (~90 lines / ~2.5K tokens loaded on-demand) into a ~120-token system prompt injection that's always active when enabled. No on-demand read needed.

## Usage

```bash
pi --caveman          # Full mode (default)
pi --caveman-lite     # Professional tight, keep articles/sentences
pi --caveman-ultra    # Max compression, abbreviations, arrows
```

Mid-session toggle:

```
/caveman              # Picker: off / lite / full / ultra
/caveman full         # Set directly
/caveman off          # Disable
```

## Context cost

Only the active level's rules are injected (~60-100 tokens). Other levels stay in process memory.

The original skill descriptions are hidden from the system prompt via `disable-model-invocation: true` in their SKILL.md frontmatter, saving ~1.6K chars per session.
