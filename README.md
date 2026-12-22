# vite-plugin-split-profiler

**A Vite plugin that finds unused JavaScript in your initial bundle** and tells you what to code-split, based on real user sessions.

Bundle analyzers show how big your code is. This plugin shows whether your users actually **use** it. It records real sessions against an instrumented build, then reports on your normal build:

- **Cold code in the initial chunks**: modules that every visitor downloads but almost no session uses. Each one comes with the import chain that pulled it in, so you know where to put the `import()`.
- **Hot lazy chunks**: dynamic chunks that load on almost every visit right after start. Making them lazy saves nothing and adds a network round trip. The plugin can add `<link rel="modulepreload">` for them.
- **A budget** for cold code that fails the build in CI.

```
split-profiler · 4 recorded session(s)
  Initial JS 4.02 kB · measured 3.46 kB · cold 1.41 kB (35%)

Cold code in the initial chunks (used in < 5% of sessions)
    1.41 kB  src/export-csv.ts  used in 0% of 4 sessions · assets/index-iLr1xErx.js
             imported via index.html → src/main.ts → src/export-csv.ts
  → load these behind a dynamic import() where they are first needed

Lazy chunks that load on almost every visit (≥ 90% of sessions, median ≤ 2000 ms)
    0.35 kB  assets/dashboard-BWXE-I9k.js  loaded in 100% of sessions, median 21 ms
  → added <link rel="modulepreload"> for these to the HTML
```

## Installation

```bash
npm install -D @luffyts/vite-plugin-split-profiler
```

This package was called `vite-plugin-split-profiler` up to version 0.3.0. To move, change the name in your `package.json` and imports.

## Usage

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import splitProfiler from '@luffyts/vite-plugin-split-profiler'

export default defineConfig({
  plugins: [splitProfiler({ autoPreloadHotChunks: true })],
})
```

1. **Make a profile build.** It is instrumented and must not be deployed.
   ```bash
   SPLIT_PROFILE=1 vite build
   ```
2. **Record sessions.** Run `vite preview` and use the app. Each page sends its session when it is hidden or closed, and `vite preview` saves it to `.split-profile/sessions.jsonl`. You can also record from your e2e suite (see below).
3. **Build normally.** The report is printed after the build and written to `.split-profile/report.json`.
   ```bash
   vite build
   ```

### Recording from Playwright

Run the e2e suite against the profile build and save each test's session:

```ts
import { test } from '@playwright/test'
import { recordSplitProfile } from '@luffyts/vite-plugin-split-profiler/playwright'

test.afterEach(async ({ page }) => {
  await recordSplitProfile(page, { root: process.cwd() })
})
```

This works with any server, not only `vite preview`, and with any page object that has `evaluate` (Puppeteer too).

## Options

| Option | Default | |
|---|---|---|
| `profile` | `process.env.SPLIT_PROFILE === '1'` | Make an instrumented profile build instead of analysing. |
| `include` / `exclude` | `['src/**']` / `[/node_modules/]` | Modules to measure. To measure dependencies too, use `include: ['src/**', /node_modules/], exclude: []`. |
| `dir` | `'.split-profile'` | Where sessions and `report.json` are kept, relative to the Vite root. |
| `endpoint` | `'/__split-profiler'` | Path the profile build posts sessions to. `vite preview` serves it. |
| `thresholds.coldUsage` | `0.05` | A module in the initial chunks is cold when fewer than this share of sessions use it. |
| `thresholds.hotLazy` | `0.9` | A lazy chunk is hot when at least this share of sessions load it… |
| `thresholds.hotWithinMs` | `2000` | …with a median load time no later than this. |
| `thresholds.minSessions` | `5` | Until this many sessions exist, the report is a preview: nothing is preloaded and no budget is enforced. |
| `budget.coldEntryKb` | none | Fail the build when cold code in the initial chunks exceeds this many kB (minified, estimated). |
| `autoPreloadHotChunks` | `false` | Add `<link rel="modulepreload">` for hot lazy chunks and their static imports. |
| `log` | `true` | Print the report. |

## How it works

In a profile build, every function in a measured module gets a one-line marker. A module counts as **used** in a session when any of its functions runs *after* the module has finished evaluating. Calls made while the module initialises don't count, so `const x = setup()` at the top of an unused module does not make it look used. They are recorded separately, though: a module whose code only ever runs while it loads, such as a data module that builds its export with `items.map(…)`, is never called cold, because its exports may still be read and reading is not measured. The end of each module records when it finished evaluating; for a lazy chunk, that is when it loaded.

The profile build adds a small collector script to its entry chunks, so it also works with frameworks that render their own HTML (it was tried on TanStack Start with the Cloudflare adapter).

Results are keyed by file path, not by chunk, plus any query a plugin adds to the module id (TanStack Router's `?tsr-split=component`, for example). That means sessions recorded on an older build still apply after you change the code or how it is split.

During a normal build, the plugin reads the recorded sessions together with the real chunk graph:
- Sizes are each module's share of its final minified chunk.
- Import chains come from the module graph. The printed chain starts at your own code and skips the hops inside a dependency; `report.json` keeps the full chain.
- Never reported, because they cannot be made lazy: entry modules, the scripts that `index.html` loads directly, and the eager part of a file that a plugin has already split into an eager and a lazy part (such as a TanStack Router route file).

## Limitations

- **The advice is only as good as the sessions.** E2E suites exercise rare paths more often than real users do. Record sessions that look like real traffic, and treat low-traffic results with care.
- **Measured per file.** A module that is mostly unused but has one hot function counts as used.
- **Modules without functions are not measured,** for example plain data tables, and neither are modules whose functions only run while they load. Their bytes appear under "Initial JS" but not under "measured".
- **Dependencies are not measured by default.** In an app built on a framework, most of the initial JS lives in `node_modules`, so "measured" can be a small share of it. Measuring dependencies (see `include`) covers more, but most of what it finds is framework code you cannot split yourself.
- **All pages are pooled.** In a multi-page app, a chunk used on one page is judged against sessions from every page.
- **Only Vite 8 (Rolldown) client builds are tested.**

## In CI

Commit `.split-profile/sessions.jsonl`, or generate it in CI by running the e2e suite against a profile build first. Then set `budget.coldEntryKb` so the normal build fails when someone adds a heavy static import that users rarely need.

## Example

```bash
pnpm example:profile   # instrumented build of ./example
pnpm example:preview   # open http://localhost:4317, reload a few times
pnpm example:build     # normal build + report
```

## Development

```bash
pnpm test        # unit tests + builds of ./example
pnpm typecheck
pnpm check       # both of the above
pnpm build       # emits dist/
```

### Releasing

Bump `version` in `package.json` (for example `npm version minor`), then push to `main`. The [Release workflow](.github/workflows/npm-publish.yml) sees that npm doesn't have that version yet. It runs `pnpm check`, builds, publishes to npm through [trusted publishing](https://docs.npmjs.com/trusted-publishers/) (no npm token is stored), and creates a GitHub release. Versions with a pre-release suffix, such as `0.2.0-beta.0`, go to the `next` dist-tag.
