# dsh-kaogong — Offline Exam-Prep Platform for DeepSeek Harness · v1.38.0

[![npm](https://img.shields.io/npm/v/dsh-kaogong.svg?label=npm&color=cb3837)](https://www.npmjs.com/package/dsh-kaogong)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![offline-first](https://img.shields.io/badge/offline-100%25-10b981)](#quick-start)
[![tests](https://img.shields.io/badge/tests-vitest%20508%20%C3%97%2062%20files-10b981)](#development--verification)

> **In one line**: dsh-kaogong integrates **16 open-source exam-prep repositories** into a **native, fully offline** learning platform inside [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) — question drills, SRS wrong-answer book, past papers, full mock exams, essay grading, Huasheng13 methodology, an interactive knowledge graph, and an observability panel.

> 中文文档请以 [README.md](./README.md) 为准（中文为唯一事实源）。

## Quick Start

1. Install the plugin bundle from the DSH marketplace or `npm i -g dsh-kaogong`.
2. Open the left sidebar panel **考公学习** (or the right-side tab).
3. In **题库管理** (Repository Manager), install the required question banks with one click — all data lives outside the package and survives upgrades.

## Prerequisites

- DeepSeek Harness `>= 0.2.3-alpha.1 || >= 0.3.0-rc.0` (lower bound only, no upper bound; newer hosts included).
- Node.js with `node:sqlite` support (Node 22+ recommended).
- No runtime npm dependencies — the plugin ships zero third-party runtime packages.

## Core Features

- **Unified question pool** — cross-source retrieval (FTS5 trigram), layered sampling, de-duplicated aggregation.
- **Past papers** — 1,683 papers (2008–2026) with answer/learn/browse modes and full material rendering.
- **Mock exams** — timed full-paper runs with server-side grading and answer hiding.
- **Essay grading** — offline rule engine (coverage / structure / length / language).
- **Huasheng13 methodology** — six-module corpus with BM25 retrieval and coverage mapping.
- **Knowledge graph** — force-directed layout (Fruchterman–Reingold), sub-graph drill-down, shortest path.
- **Observability** — capability reconciliation, telemetry p50/p95, cache hit rate, lifecycle timeline.
- **Accessibility** — keyboard focus rings, reduced-motion support, semantic buttons, WCAG AA contrast, SVG icons.

## Architecture

The client is a single combo-factory bundle (DSH Web loader format) built from TSX modules by a zero-dependency bundler. Views are registered in `view-registry.ts`; reusable components are catalogued in `component-registry.ts`; hooks live under `src/client/hooks/`; semantic colour tokens live in `ui-tokens.ts`. The host half registers tools with `{schema, render}` output contracts. See [ARCH-LAYOUT.md](./docs/agents/ARCH-LAYOUT.md) and [BRANCHING-STRATEGY.md](./docs/agents/BRANCHING-STRATEGY.md) for the full conventions (Git Flow complete model: `feature/<ISSUE>-<slug>`, `release/<x.y>`, `hotfix/<ISSUE>-<slug>`).

## Development & Verification

```bash
npm run build          # tsc + bundler + combo guard
npm run typecheck      # type gate only (tsc --noEmit)
npm run test:all       # build + real Cordis Loader e2e (17) + vitest (62 files / 508 assertions)
npm run docs:check     # six documentation checks
npm run facts:check    # capability counts from manifest
```

Validation runs in an isolated sandbox profile (`--profile sb-kaogong`); see [ISOLATION.md](./docs/agents/ISOLATION.md).

## Contribution

Contributions follow [CONTRIBUTING.md](./CONTRIBUTING.md): Conventional Commits, four-reviewer self-review before PR, `feature/* → develop` (squash), `develop → main` release via merge commit. Remaining work is tracked only in [BACKLOG.md](./docs/agents/BACKLOG.md).

## License & Disclaimer

MIT — see [LICENSE](./LICENSE). All question-bank data belongs to its original upstream authors; this project aggregates and indexes it locally and does not redistribute it. See the Chinese README's disclaimer section for the full list.
