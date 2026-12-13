---
name: paperbeam-workflow
description: Core PaperBeam development, multi-viewport verification, pre-deploy doc hygiene, and commit workflow. Use whenever building features, fixing bugs, updating UI/assets, or preparing commits and deploys.
---

# PaperBeam Core Development & Pre-Deploy Workflow

Follow this end-to-end lifecycle on every PaperBeam change so architecture invariants, live browser quality, and documentation stay synchronized without drift.

## 1. Pre-Edit Grounding

1. Check [`AGENTS.md`](../../../AGENTS.md) **Section 2 (On-Demand Spec Router)** and read ONLY the domain docs for the files you plan to touch.
2. Before touching Canvas, iOS touch, CSS layout, IndexedDB, or tests, scan [`docs/AGENT_PITFALLS.md`](../../../docs/AGENT_PITFALLS.md) for known traps in that domain.
3. Keep all single-source limits in [`src/core/constants.ts`](../../../src/core/constants.ts); never hardcode duplicate caps in render, UI, or test files without importing or asserting them.

## 2. Implementation Guardrails

- **Privacy & CSP:** Zero analytics, zero external URLs/CDNs, self-hosted `.woff2`/SVG assets only, zero inline `<script>` or `style=""` attributes (use `element.style.setProperty(...)`).
- **Ergonomics & Budgets:** Keep every tracked file `<= 800` lines and `<= 45,000` bytes (`AGENTS.md <= 14,000` bytes), zero `biome-ignore`, zero postfix `!`, and production JS bundle `<= 1,000 kB`.
- **Portability (`REPO-PORTABILITY-01`):** Zero OS home paths, personal domains/emails, LAN IPs, secrets, or host-specific harness strings in tracked files.

## 3. Verification & Visual Sign-Off

1. **Offline preflight:** Run `./node_modules/.bin/tsc --noEmit` and `npm run verify:fast` (`biome check`, Vitest unit suites, `tsc`, `vite build`). Verify `wc -l <= 800` on edited files.
2. **Loopback browser audits (ports `4178`–`4182`, standalone commands without `&&` / `;`):**
   - Quick dev loop: `./node_modules/.bin/tsx scripts/self-audit.ts --skip-build --mode quick --out-dir <artifact-dir>`
   - UI/craft/vector changes: run `npm run audit:artwork -- --out-dir <artifact-dir>` (or `self-audit --mode milestone`) across landscape + portrait outputs.
   - E2E & goldens (never concurrent on `4178`): `./node_modules/.bin/playwright test` and `-c playwright.visual.config.ts`.
3. **Inspect previews (`<= 1.4 MB`):** Visually inspect generated contact sheets and action filmstrips across tablets, phones, and `--high-contrast` before reporting completion.

## 4. Mandatory Pre-Commit / Pre-Deploy Doc Hygiene Gate

Before staging, committing, or deploying **any** feature, UI change, refactor, or tooling update, perform this doc sync pass:

1. **Sync accurate state across user & agent docs:**
   - **[`README.md`](../../../README.md):** Update feature bullets, growth-stage unlocks, script commands, or project layout if user-facing behavior changed—keep prose concise and scannable.
   - **[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md):** Update human-readable system diagrams, layer pipeline, storage/SW flow, or module responsibilities if architecture changed.
   - **[`AGENTS.md`](../../../AGENTS.md):** Update Section 3 Module Map or Section 1 invariants if files/contracts were added, renamed, or deleted (keep `AGENTS.md <= 14,000` bytes).
   - **`docs/*.md` specs & [`docs/AGENT_PITFALLS.md`](../../../docs/AGENT_PITFALLS.md):** Update changed constants, UI IDs/labels, UX flows, and newly discovered bugs/lessons in the specific domain doc.
2. **Eliminate drift & dead commentary:**
   - Remove deleted/renamed file paths, retired DOM IDs, old UI names, and historical patch commentary (write current state cleanly instead of contrasting against removed behavior).
   - Keep numbers identical across code and docs (`src/core/constants.ts`, `coloring-converter.ts`, viewport counts, flow counts).
3. **Run automated doc-drift verification:**
   - Run `npm run verify:fast` **after** final doc edits—[`tests/unit/architecture-and-guardrails.test.ts`](../../../tests/unit/architecture-and-guardrails.test.ts) automatically verifies markdown links, explicit repo paths, module names, synced constants, stale string bans, and line/byte budgets.

## 5. Git Commit & Push SOP

- Write scratch scripts and verification screenshots strictly outside the repo; verify clean `git status` before staging.
- Run standalone `git add -A` and `git commit -m "..."`.
- **Never run `git push`** unless explicitly instructed by the user.
