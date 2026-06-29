---
name: commit-agent
description: Delegates commit grouping and commit-message drafting to a GPT-5.5 low-reasoning subagent, then stages and commits deliberately in Daniel's plain-language style. Use when asked to commit changes, split a diff into multiple commits, write commit messages "the way I like", or use a commit agent.
---

# Commit Agent

Use a subagent to plan commit groups and messages, then perform staging and commits in the current thread.

## Delegation

Spawn one subagent with:

- `model: gpt-5.5`
- `reasoning_effort: low`

Pass the subagent:

- Current repository path.
- `git status --short`.
- The relevant diff or a clear pointer to inspect it.
- A concise summary of the user's messages that gives the high-level impression of what features, fixes, or cleanup were requested.
- Any explicit commit constraints from the user or repo instructions.

Ask the subagent to return commit groups and commit messages only. Do the actual staging and committing yourself in the current thread so the live worktree is the source of truth.

## Commit Style

Two jobs:

1. Split the diff into separate commits by concept.
- Separate ideologically different changes.
- Do not mix feature work, cleanup, refactors, bug fixes, styling, logging, or experiments unless one is required for the other.
- If part of the diff could be reverted independently, it should usually be its own commit.
- Do not hide mixed work under `misc`, `cleanup`, or `tweaks`.

2. Write the commit message in plain language.
- Use a short natural subject.
- Usually use lowercase for focused commits.
- Usually include bullets with more detail.
- Skip the body only if the commit is truly self-documenting.
- Put detail in the body, not crammed into the subject.
- No conventional commit prefixes.

Default format:

```text
added a skill for commiting

- detail 1
- detail 2
```

Before committing, say what the commit groups are. Then stage and commit each group deliberately.
