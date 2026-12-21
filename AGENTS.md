# Agent notes

## Shared planning and handoff (required for every coding agent)

所有 Coding Agent（Claude、Codex、Cursor、Grok 等）在开始仓库任务时必须阅读本文件和 [`docs/ROADMAP.md`](docs/ROADMAP.md)。开发完成或暂停时必须更新任务状态，避免其他 Agent 重复开发或遗漏重要决策。

- Before work: read this file, the current roadmap, linked design notes and relevant open PRs; fetch the latest base/head; confirm the task ID, dependencies, acceptance criteria, and any release/privacy gate. Do not assume an old branch or prior conversation is the current state.
- Coordinate by stable task ID. Check existing PRs before starting; record the working branch/PR and status as early as practical in the roadmap or PR linked from it. If another agent is already working on the same scope, coordinate rather than duplicate. Do not silently overwrite concurrent roadmap edits.
- During work: preserve relevant product decisions, rationale, observations, uncertainties, changes to scope and test evidence in the linked design document or task PR. Never record credentials, session cookies, conversation contents, or personal raw usage data in the repository.
- Before ending, including blocked or paused work: update `docs/ROADMAP.md` or submit the update in the task PR if the current default branch cannot be edited safely. Record status, actual branch/PR, tests actually run and results, remaining gaps, next action, and any owner decision required. Keep dates and estimates separate from verified completion. `Draft/tested` is not `merged`, `released`, or fully verified.
- When the default branch lacks the newest roadmap update, read the linked active planning PR as well. Do not merge or release without the product owner's authorization, including document-only changes that trigger release/Pages automation. Do not change workflow/permissions just to bypass a gate.
- Preserve the existing UI preview requirement below. For read-only consultations, only update documentation if a meaningful product decision or new task needs recording; do not invent development status.


## UI / UX previews (required)

凡是界面、动效、文案可见的改动，PR 和回复里都必须带预览图或预览视频。

That means any change a person can see in the product: layout, motion, copy, color, empty or error states, the mascot, the landing page. Ship a preview **image** or **video** in both:

1. The pull request description
2. The reply to whoever asked for the change

Put the same artifacts on the GitHub PR so review comments sit next to the preview. Code-only work (parsers, storage, tests with no visible UI) does not need a visual preview.
