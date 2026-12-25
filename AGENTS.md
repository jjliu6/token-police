# Agent notes

## UI / UX previews (required)

凡是界面、动效、文案可见的改动，PR 和回复里都必须带预览图或预览视频。

That means any change a person can see in the product: layout, motion, copy, color, empty or error states, the mascot, the landing page. Ship a preview **image** or **video** in both:

1. The pull request description
2. The reply to whoever asked for the change

Put the same artifacts on the GitHub PR so review comments sit next to the preview. Code-only work (parsers, storage, tests with no visible UI) does not need a visual preview.

## AI Usage Audit (planned feature)

Read [the product and delivery plan](docs/AI-USAGE-AUDIT.md) before changing Audit, its entrypoints or its Dispatch integration. V1 adds Audit alongside Cross-check and Dispatch in the footer and badge menu. Keep Logs and the existing Share flow, using a compact accessible Share icon.

- Current thread uses copy in place. History audits prepare separate chat drafts with manual submission and explicit history confirmation in the prompt. Never inherit auto-send.
- Keep the V2 context provider null in V1. No history capture, usage data injection, new permissions or report collection.
- Follow the plan’s test matrix and preview requirements above. Keep V2 data integration and V3 report aggregation out of the V1 PR.
