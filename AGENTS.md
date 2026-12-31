# Developer Protocol

**Server:** satellite-imagery-mcp-server
**Version:** 0.3.0
**Framework:** [@cyanheads/mcp-ts-core](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) `^0.13.29`
**Engines:** Bun ≥1.5.0, Node ≥24.0.0
**MCP SDK:** `@modelcontextprotocol/server` ^2.6.0
**Zod:** ^4.6.7

> **Read the framework docs first:** `node_modules/@cyanheads/mcp-ts-core/CLAUDE.md` contains the full API reference — builders, Context, error codes, exports, patterns. This file covers server-specific conventions only.

Seven read-only tools query public satellite and aerial image catalogs without an API key. An eighth tool, `imagery_save_picture`, saves rendered blocks only over stdio with `IMAGERY_SAVE_DIR` set. There are no domain resources or prompts. The published `satellite-imagery-guide` skill is served via `createApp({ skills: 'skills' })`. [`docs/design.md`](./docs/design.md) holds the input and output rules, measurement methods, upstream calls and decisions.

---

## What's Next?

When the user asks what's next or needs direction, suggest options based on the current project state. Common next steps:

1. **Add or change a tool** — use the `add-tool` skill, and update `docs/design.md` with it
2. **Add services** — scaffold domain service integrations using the `add-service` skill
3. **Add tests** — scaffold tests for existing definitions using the `add-test` skill
4. **Field-test definitions** — exercise tools with real inputs using the `field-test` skill, get a report of issues and pain points
5. **Run `devcheck`** — lint, format, typecheck, and security audit
6. **Run the `security-pass` skill** — audit handlers for MCP-specific security gaps: output injection, scope blast radius, input sinks, tenant isolation
7. **Run the `polish-docs-meta` skill** — bring README, CHANGELOG, metadata, and agent protocol in line with the code
8. **Run the `maintenance` skill** — investigate changelogs, adopt upstream changes, and sync skills after `bun update --latest`

Tailor suggestions to what's actually missing or stale — don't recite the full list every time.

---

## Core Rules

- **Logic throws, framework catches.** Handlers throw on failure. A handler catches only to turn a failure into a declared reason, such as the call deadline into `deadline_exceeded`, and rethrows everything else.
- **Use `ctx.log`** for request-scoped logging. No `console` calls.
- **Use `ctx.state`** for tenant-scoped storage. Never access persistence directly.
- **Need input the caller didn't supply?** `return ctx.requestInput(...)` and read `ctx.inputs` when the handler is re-entered. Never `await` for user input mid-handler.
- **Secrets in env vars only** — never hardcoded.
- **Cut noise.** Add only what earns its place: no speculative generality, no guards for states the framework already prevents (Zod-validated params, classified errors), no abstraction until a third caller proves it, no option nothing sets.
- **Close the loop on issues.** When implementing work tracked by a GitHub issue, comment on the issue with what landed and close it. Do both — a comment without a close leaves stale issues open; a close without a comment leaves no record of what shipped. The comment is for future readers — state the concrete changes, not the conversation that produced them.

**Rules of this server**

- **One table of facts.** Sources, views, thresholds, class codes, credit lines, and limits live in `services/reference/reference-tables.ts`. Services compute from it and `imagery_list_reference` prints it.
- **Every picture and measurement carries `license` and `credit`.** Non-commercial imagery carries `non_commercial: true`.
- **Never claim what a picture shows.** Results say what was returned and how it was made.
- **Third-party text is data.** Place names, image titles, and event descriptions are quoted and escaped in `format()`.
- **One call, 50 s.** A handler starts a budget with `startCallBudget(ctx.signal)`, returns what is finished, and says what is missing with `complete: false` and a `notice`.
- **Signed file links are never returned.** Planetary Computer's terms bar sharing its tokens.

---

## Patterns

### Tool

Abridged from `imagery_get_land_cover` (`src/mcp-server/tools/definitions/get-land-cover.tool.ts`):

```ts
export const getLandCoverTool = tool('imagery_get_land_cover', {
  description: `Get how much of an area is water, trees, ... for any years from ${FIRST_YEAR} to ${LAST_YEAR}.`,
  annotations: { readOnlyHint: true, openWorldHint: true },
  auth: ['tool:imagery_get_land_cover:read'],
  input: z.object({
    ...areaInput, // place, bbox, latitude, longitude, size_km, geometry
    years: yearsInput(FIRST_YEAR, LAST_YEAR).describe('Years to report.'),
    include_map: blank(z.boolean().default(false)).describe('Also return one map per year.'),
  }),
  output: z.object({ /* status, area, years, change, missing_years, method, license, credit */ }),
  enrichment: resultEnrichment, // complete, notice
  enrichmentTrailer: { notice: { render: renderNotice } },
  errors: [...AREA_ERRORS, SHARED_ERRORS.server_busy /* , ... */],

  async handler(input, ctx) {
    ctx.enrich({ complete: true });
    using budget = startCallBudget(ctx.signal);
    const work = await unlessTimeIsUp(budget, async () => {
      const area = await getServices().areas.resolve(input, budget, ctx);
      return { area, ...(await readYears(wanted, area, budget, ctx)) };
    });
    // ... measure, draw maps with pictureBlocks(ctx), collect notices
    if (missing.length > 0) ctx.enrich({ complete: false });
    return { status, area: areaOutput(area), years, change, missing_years: missing, method, license, credit };
  },

  // format() is the markdown twin of structuredContent: every output field appears in it.
  format: ({ area, years, credit }) => [{ type: 'text', text: '...' }],
});
```

Optional inputs are wrapped in `blank()`, which reads an empty string from a form as left out. Counts with a cap go through `applyCap(field, value, cap)`.

### Server config

`src/config/server-config.ts`:

```ts
const ServerConfigSchema = z.object({
  geocoderUrl: z
    .url({ protocol: /^https?$/ })
    .default('https://nominatim.openstreetmap.org')
    .transform((url) => url.replace(/\/+$/, '')),
  clampLimits: z.stringbool().default(true),
  saveDir: z.string().trim().min(1).optional(),
});

export function getServerConfig(): ServerConfig {
  parsed ??= parseEnvConfig(ServerConfigSchema, {
    geocoderUrl: 'IMAGERY_GEOCODER_URL',
    clampLimits: 'IMAGERY_CLAMP_LIMITS',
    saveDir: 'IMAGERY_SAVE_DIR',
  });
  return parsed;
}
```

`parseEnvConfig` maps Zod schema paths → env var names so errors name the variable (`IMAGERY_GEOCODER_URL`) not the path (`geocoderUrl`). For env booleans use `z.stringbool()`, never `z.coerce.boolean()` — `Boolean("false")` is `true`.

### Entry point

`src/index.ts`:

```ts
await createApp({
  name: 'satellite-imagery-mcp-server',
  title: 'satellite-imagery-mcp-server',
  instructions: SERVER_INSTRUCTIONS,
  sessionMode: 'stateless', // no tool asks the caller for input mid-call
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' }, // off unless the user opts in
  tools: allToolDefinitions,
  skills: 'skills',
  setup() {
    getServerConfig();
    initServices();
  },
  teardown() {
    disposeServices(); // the request pacers
  },
});
```

---

## Context

Handlers receive a unified `ctx` object. What this server uses:

| Property | Description |
|:---------|:------------|
| `ctx.log` | Request-scoped logger — `.debug()`, `.info()`, `.notice()`, `.warning()`, `.error()`. Dual-sink: Pino **and** `notifications/message` to the client, so treat it as client-visible. |
| `ctx.enrich` | The six area tools set `complete` and, when needed, one `notice`. |
| `ctx.content` | Image blocks, through `pictureBlocks(ctx)`. Image bytes never enter `structuredContent`. |
| `ctx.fail` | Throws a reason declared in the tool's `errors`. |
| `ctx.signal` | `AbortSignal` for cancellation. The call budget joins it with the 50 s clock. |

---

## Errors

Handlers throw — the framework catches, classifies, and formats.

Each tool declares its contract inline: `errors: [{ reason, code, when, recovery, retryable?, thrownBy? }]`. Entries several tools share come from `SHARED_ERRORS` in `mcp-server/tools/shared/outputs.ts`; a tool spreads one and gives its own `recovery` where the shared text names something it does not have. Mark an entry the service layer throws with `thrownBy: 'service'`.

```ts
errors: [
  ...AREA_ERRORS,
  {
    ...SHARED_ERRORS.source_unavailable,
    recovery: 'Retry shortly, or set source to landsat or sentinel-2, whichever was not used.',
  },
  { reason: 'invalid_season', code: JsonRpcErrorCode.ValidationError,
    when: 'season is not one month or a range of months, or is given without every set to year.',
    recovery: 'Pass season as a month or range such as 7-8 together with every set to year.' },
],
async handler(input, ctx) {
  if (season && every !== 'year') throw ctx.fail('invalid_season', `season is "${input.season}" ...`);
}
```

Services throw through the factories with `data: { reason }`, as `applyCap` does for `over_limit`. See the framework CLAUDE.md and the `api-errors` skill for the auto-classification table and all factories.

---

## Structure

```text
src/
  index.ts                              # createApp() entry point
  config/
    server-config.ts                    # IMAGERY_GEOCODER_URL, IMAGERY_CLAMP_LIMITS, IMAGERY_SAVE_DIR
  mcp-server/
    server-instructions.ts              # Orientation sent on initialize
    tools/
      definitions/                      # One *.tool.ts per tool; index.ts registers them
      {get-image,compare-dates,measure-area,get-land-cover,find-scenes}/
                                        # The steps and notice texts of one tool
      shared/                           # Area and date inputs, caps, outputs, paging, text
  services/
    types.ts  registry.ts  init-services.ts   # Interfaces, getServices(), construction
    reference/                          # Every fixed fact of the server
    catalog/  pixels/  selection/  raster/    # Passes, reads, picking a pass, math and picture files
    geo/  place/                        # Areas and grids, geocoder
    earth-search/                       # Second source of Sentinel-2
    noaa/                               # Flight index and aerial tile reads
    pictures/                           # Recent stdio images and exclusive local saves
    disasters/  land-cover/  water/     # Event catalogs, land cover maps, water record
    shared/                             # HTTP, call budget, caches, raster slots
tests/                                  # Mirrors src/, with helpers/, fixtures/, fuzz/, smoke/
```

Handlers and services reach each other through `getServices()`. From each other's folders they import types and pure functions alone.

---

## Naming

| What | Convention | Example |
|:-----|:-----------|:--------|
| Files | kebab-case with suffix | `find-scenes.tool.ts` |
| Tool names | `imagery_` + snake_case | `imagery_measure_area` |
| Field names | snake_case | `area_cloud_percent` |
| Directories | kebab-case | `src/services/earth-search/` |
| Descriptions | Single string or template literal, no `+` concatenation | |

---

## Skills

Two skill trees live at the project root, written for different readers:

| Tree | For | Written by |
|:-----|:----|:-----------|
| `framework-skills/` | The agent developing this server — framework skills (`metadata.audience: external`) plus any development-time skills of the server's own | `init` and the `maintenance` sync (framework skills); you (your own) |
| `skills/` | The agents that install the server and call its tools — tool chains, identifier sources, gates | You, deliberately, with the `add-skill` skill. Publishes `satellite-imagery-guide` |

Development skills are modular instructions. Read them directly when a task matches — e.g., `framework-skills/add-tool/SKILL.md` when adding a tool. `bun run list-skills` prints the full registry. Their directory is deliberately not `skills/`: Claude Code and Codex auto-load a plugin's root `skills/`, so a server that ships `.claude-plugin/` or `.codex-plugin/` would hand them to every agent that installs it.

A published skill in root `skills/` reaches plugin installs and the `.mcpb` bundle as-is, ships in the npm package and the Docker image, and reaches MCP clients when the server opts in with `createApp({ skills: 'skills' })`. `lint:packaging` validates the tree.

**Agent skill directory:** Copy `framework-skills/` into the directory your agent discovers (Claude Code: `.claude/skills/`, others: equivalent). Skills then load as context without referencing `framework-skills/` paths. After framework updates, run the `maintenance` skill — Phase B re-syncs the agent directory.

Available skills:

| Skill | Purpose |
|:------|:--------|
| `setup` | Post-init project orientation |
| `design-mcp-server` | Design tool surface, resources, and services for a new server |
| `add-tool` | Scaffold a new tool definition |
| `add-app-tool` | Scaffold an MCP App tool + paired UI resource |
| `add-resource` | Scaffold a new resource definition |
| `add-prompt` | Scaffold a new prompt definition |
| `add-skill` | Author a skill the server publishes in root `skills/` for the agents that use it — when one earns its place, structure, validation, delivery |
| `add-service` | Scaffold a new service integration |
| `add-test` | Scaffold test file for a tool, resource, or service |
| `field-test` | Exercise tools/resources/prompts with real inputs, verify behavior, report issues |
| `tool-defs-analysis` | Read-only audit of MCP definition language across the surface — voice, leaks, defaults, recovery hints, output descriptions |
| `security-pass` | Audit server for MCP-flavored security gaps: output injection, scope blast radius, input sinks, tenant isolation |
| `code-simplifier` | Post-session cleanup against `git diff` — modernize syntax, consolidate duplication, align with the codebase |
| `polish-docs-meta` | Finalize docs, README, metadata, and agent protocol for shipping |
| `git-wrapup` | Land working-tree changes as a commit stack — version bump, changelog, verify, commit by concern, release commit on top. No tag, no push to main; opens the release PR when the project declares release PR mode |
| `release-pr-review` | Review pass on an open release PR — simplifier + correctness review, fixes as ordinary commits on top of the stack, PR body kept in sync. Release PR mode only |
| `release-and-publish` | Fast-forward merge (release PR mode) + tag + push + npm + MCP Registry + GH Release + Docker. Picks up from `git-wrapup` |
| `maintenance` | Investigate changelogs, adopt upstream changes, sync skills to agent dirs |
| `orchestrations` | Chain task skills into a gated multi-phase pipeline — build-out, QA-fix, update-ship — when you can spawn sub-agents |
| `report-issue-framework` | File a bug or feature request against `@cyanheads/mcp-ts-core` via `gh` CLI |
| `report-issue-local` | File a bug or feature request against this server's own repo via `gh` CLI |
| `techniques` | Catalog of response/data-shaping techniques — overflow handling, payload shaping, retrieval patterns |
| `api-auth` | Auth modes, scopes, JWT/OAuth |
| `api-canvas` | DataCanvas: register tabular data, run SQL, export, plus the `spillover()` helper for big result sets — Tier 3 opt-in |
| `api-config` | AppConfig, parseConfig, env vars |
| `api-context` | Context interface, RequestContext, logger, state, multi-round-trip input |
| `api-errors` | McpError, JsonRpcErrorCode, error patterns |
| `api-linter` | Definition linter rule catalog — invoked by `bun run lint:mcp` and `devcheck` |
| `api-mirror` | MirrorService: persistent self-refreshing local mirror (embedded SQLite + FTS5) of a bulk upstream dataset — Tier 3 opt-in |
| `api-services` | LLM, Speech, Graph services |
| `api-testing` | createMockContext, test patterns |
| `api-utils` | Formatting, parsing, security, pagination, scheduling, telemetry helpers |
| `api-telemetry` | OTel catalog: spans, metrics, completion logs, env config, cardinality rules |
| `api-workers` | Cloudflare Workers runtime |

**Chaining skills into pipelines.** When the user wants a multi-phase effort — build this server out, QA-and-fix the surface, update-and-ship — *and you can spawn sub-agents*, `framework-skills/orchestrations/SKILL.md` sequences the task skills above into a gated pipeline with verification at each step. Read it to drive the run. Optional: skip it if you can't orchestrate sub-agents, and ignore it entirely if you were *spawned* as one — you've already been scoped to a single phase.

When you complete a skill's checklist, check the boxes and add a completion timestamp at the end (e.g., `Completed: 2026-03-11`).

---

## Commands

**Runtime:** Scripts use Bun's native TypeScript execution — `bun run <cmd>` is the standard invocation. `npm run <cmd>` also works (npm delegates to bun).

| Command | Purpose |
|:--------|:--------|
| `bun run build` | Compile TypeScript |
| `bun run rebuild` | Clean + build |
| `bun run clean` | Remove build artifacts |
| `bun run devcheck` | Lint + format + typecheck + security + changelog sync |
| `bun run audit:fix` | `bun audit fix` — upgrade vulnerable packages to the lowest safe version within existing ranges (`--dry-run` previews, `--latest` rewrites ranges). First response when `devcheck` flags a transitive advisory; then `bun update <name>`, then `bun dedupe` |
| `bun run audit:refresh` | Delete `bun.lock` and reinstall. Last resort after `audit:fix`, `bun update <name>`, and `bun dedupe` — re-resolves every ranged dep (the framework pin included) and rewrites the lockfile as `lockfileVersion: 2` |
| `bun run lint:mcp` | Run the MCP definition linter standalone (rule catalog: `api-linter` skill) |
| `bun run lint:packaging` | Packaging surface checks — `package.json` `author`, `server.json`/`manifest.json` env-var parity, `.mcpbignore` coverage, plugin manifests, the published `skills/` tree, one `@opentelemetry/api` version for the framework and the OTel SDK (run by devcheck) |
| `bun run list-skills` | Print the skill registry |
| `bun run tree` | Generate directory structure doc |
| `bun run format` | Auto-fix formatting (safe fixes only) |
| `bun run format:unsafe` | Also apply Biome's unsafe autofixes — review the diff; they can change behavior |
| `bun run test` | Run tests (Vitest — use `bun run test`, not `bun test`) |
| `bun run test:coverage` | Run tests with coverage |
| `bun run start` | Run the built server |
| `bun run start:stdio` | Production mode (stdio) |
| `bun run start:http` | Production mode (HTTP) |
| `bun run changelog:build` | Regenerate `CHANGELOG.md` from `changelog/*.md` |
| `bun run changelog:check` | Verify `CHANGELOG.md` is in sync (used by devcheck) |
| `bun run bundle` | Build, pack, and clean a `.mcpb` for one-click Claude Desktop install |
| `bun run release:github` | Create the GitHub Release (used by `release-and-publish`) |
| `bun run publish-mcp` | Publish `server.json` to the MCP Registry (used by `release-and-publish`) |

**CI is one file.** `.github/workflows/codeql.yml` (scaffolded) is the only GitHub Actions workflow: CodeQL is GitHub-owned end to end, and the file runs only while the repo's CodeQL *default setup* is turned off. Verification — `devcheck`, tests, the release gates — runs locally; don't add a workflow that re-runs it.

---

## Bundling

`bun run bundle` produces a `.mcpb` extension bundle for one-click install in Claude Desktop. `mcpb pack` reads `.mcpbignore`, not `.gitignore`, so every root path the bundle must not ship — source, tests, docs, caches, logs, agent docs, plugin manifests, gitignored local files — needs a root-anchored line there (`/docs/`, never `docs/`, which also strips `node_modules/*/docs/`); `lint:packaging` names each missing or unanchored line. Root `skills/` ships on purpose. The pack step is followed by `scripts/clean-mcpb.ts`, which prunes dev dependencies (`mcpb clean`) and strips agent docs, platform-specific native bindings, build output, build-only package files, and dependency test suites from `node_modules/**`. MCPB is stdio-only.

**Adding an env var requires every client file:** `server.json` (`environmentVariables[]`), `manifest.json` (`mcp_config.env` + `user_config`), `.claude-plugin/plugin.json` (`userConfig` + `env`), `.codex-plugin/mcp.json` (`env_vars`), `.env.example`, and the README's configuration table. `lint:packaging` (run by `devcheck`) verifies the env var names match, that every `user_config` option is wired into `mcp_config.env` as `"X": "${user_config.X}"` (the host substitutes nothing else — `"${X}"` reaches the server as that literal string), and that an optional string option carries `"default": ""`.

**README install badges** (Claude Desktop `.mcpb`, Codex, GitHub Copilot) and the `encodeURIComponent` config-generation command are ship-time concerns — run the `polish-docs-meta` skill, which carries the badge format, layout, and generation snippets in `framework-skills/polish-docs-meta/references/readme.md`.

---

## Changelog

Directory-based, grouped by minor series via the `.x` semver-wildcard convention. Source of truth: `changelog/<major.minor>.x/<version>.md` (e.g. `changelog/0.1.x/0.1.0.md`) — one file per release, shipped in the npm package. At release, author the per-version file with a concrete version and date, then run `bun run changelog:build` to regenerate the rollup. `changelog/template.md` is a **pristine format reference** — never edited or moved; read it for the frontmatter + section layout when scaffolding. `CHANGELOG.md` is a **navigation index** (header + link + summary per version), regenerated by `bun run changelog:build` — devcheck hard-fails on drift; never hand-edit it.

Each per-version file opens with YAML frontmatter:

```markdown
---
summary: "One-line headline, ≤350 chars"  # required — powers the rollup index
breaking: false                            # optional — true flags breaking changes
security: false                            # optional — true ONLY for a source-code security fix, never a dependency CVE bump
---

# 0.1.0 — YYYY-MM-DD
...
```

`breaking: true` renders a `· ⚠️ Breaking` badge — use it when consumers must update code on upgrade (signature changes, removed APIs, config renames). `security: true` renders a `· 🛡️ Security` badge and pairs with a `## Security` body section — set it only for a security fix in this server's *own source code*, never for a routine dependency or transitive CVE bump (record those under `## Dependencies`). When both are set, badges render `· ⚠️ Breaking · 🛡️ Security`.

`agent-notes` is an optional free-form field for maintenance agents processing the release downstream. Content here won't appear in the rendered CHANGELOG — it's consumed by agents running the `maintenance` skill. Use it for adoption instructions that don't fit the human-facing sections: new files to create, fields to populate, one-time migration steps. Omit entirely when there's nothing to say.

**Section order:** the Keep a Changelog sequence — Added, Changed, Deprecated, Removed, Fixed, Security — then `Dependencies` last. Include only sections with entries — don't ship empty headers.

**Tag annotations** render as GitHub Release bodies via `--notes-from-tag`. They must be structured markdown — never a flat comma-separated string. Subject omits the version number (GitHub prepends it). See `changelog/template.md` for the full format reference.

---

## Publishing

**Every release goes through a release PR, straight-through** — `git-wrapup`'s "Release PR mode", mode `straight-through`. One run: `git-wrapup` lands the commit stack on `release/<version>`, pushes it, and opens the PR (title = the release commit subject, body = the release digest: theme line, `## Changes`, `## Gates`, changelog link last); `release-and-publish` then fast-forwards `main` locally with `git merge --ff-only`, creates the tag on `main`'s tip, pushes `main` and the tag, deletes the branch, and publishes. A caller's brief may run a given release as `gated` instead — a `release-pr-review` pass on the open PR before `release-and-publish`. **Never merge through the GitHub UI or `gh pr merge`**: squash and rebase-merge are disabled in the repo settings because both rewrite the stack (rebase-merge also strips the SSH signatures), and a merge commit breaks the linear history.

---

## Imports

```ts
// Framework — z is re-exported, no separate zod import needed
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

// Server's own code — via path alias
import { getServices } from '@/services/registry.js';
```

---

## Checklist

- [ ] Zod schemas: all fields have `.describe()`, only JSON-Schema-serializable types (no `z.custom()`, `z.date()`, `z.bigint()`, `z.symbol()`, `z.void()`, `z.map()`, `z.set()`, `z.function()`, `z.nan()`; no `.transform()` in `output`, though one in `input` lists as its input type)
- [ ] Optional inputs wrapped in `blank()`, never one wrapper inside another, and the default inside it
- [ ] JSDoc `@fileoverview` + `@module` on every file
- [ ] `ctx.log` for logging
- [ ] Handlers throw on failure — declared reasons, factories, or plain `Error`
- [ ] `format()` renders every output field — different clients forward different surfaces (Claude Code → `structuredContent`, Claude Desktop → `content[]`)
- [ ] Upstream answers parsed with Zod; a value the source does not publish is absent, never zero
- [ ] Tests include a sparse upstream record with fields left out
- [ ] Fixed facts added to `reference-tables.ts`, not to the code that uses them
- [ ] New license or source: `credit` line, `non_commercial`, `imagery_list_reference`, and the README's source table
- [ ] Registered in `tools/definitions/index.ts`
- [ ] Tests use `createMockContext()` from `@cyanheads/mcp-ts-core/testing`, with fakes from `tests/helpers/`
- [ ] `plugin.json` + `mcp.json`, `.claude-plugin/plugin.json`, `.codex-plugin/`, `manifest.json`, and `server.json` in step with `package.json`; no `""` value in any `env` block
- [ ] Any new root dev path has a root-anchored line in `.mcpbignore`; `bun run bundle` and `lint:packaging` pass
- [ ] `docs/design.md` updated with the behavior that changed
- [ ] `bun run devcheck` passes
