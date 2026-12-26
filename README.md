# Meridian

Meridian is a perpetual futures exchange in development. The initial design uses a single engine to match orders across multiple markets and manage shared account collateral. Orders and mark price updates will enter the same ordered command stream.

**Current status — Phase 1, workspace foundation.** The Bun and Turborepo workspace is ready for development. Each application has a small entry point that prints a startup message. No HTTP server, trading interface, or exchange logic runs yet.

## Quick start

Use Bun 1.3.14 and Node.js 22.12 or newer. Bun manages dependencies and runs the application entry points. Node.js runs development tools such as ESLint and Vitest.

From the repository root, run

```sh
bun install --frozen-lockfile
bun run check
bun run start
```

The checks run formatting validation, linting, strict type checking, tests, and builds. The start command builds the eight applications, prints one message per application, and exits. No credentials, database, or Redis instance are required.

## Development

Run all applications in watch mode with `bun run dev`. To work on just the engine, run

```sh
bun run dev --filter=@meridian/engine
```

Edit `apps/engine/src/index.ts` to see Bun restart the entry point. Press Ctrl+C to stop watching.

| Command                | Purpose                                                           |
| ---------------------- | ----------------------------------------------------------------- |
| `bun run build`        | Bundle application entry points into each app's `dist/` directory |
| `bun run typecheck`    | Check TypeScript across the workspace without emitting files      |
| `bun run lint`         | Run ESLint with zero warnings allowed                             |
| `bun run format`       | Apply Prettier formatting                                         |
| `bun run format:check` | Check formatting without writing changes                          |
| `bun run test`         | Run Vitest once                                                   |
| `bun run check`        | Run all checks and build the applications                         |

## Workspace layout

The directories below reserve boundaries for the exchange as it grows.

| Directory           | Intended responsibility                                  |
| ------------------- | -------------------------------------------------------- |
| `apps/engine`       | Order books, matching, account balances, and risk checks |
| `apps/backend`      | HTTP API and authentication                              |
| `apps/frontend`     | Trading terminal and market views                        |
| `apps/ws`           | Live market and account updates                          |
| `apps/binance-ws`   | External reference prices                                |
| `apps/db-poller`    | Persist exchange events                                  |
| `apps/db`           | Market data aggregation and retention                    |
| `apps/market-maker` | Simulated liquidity for development                      |
| `apps/tests`        | Workspace checks and integration tests                   |

Shared tooling lives in `packages/typescript-config` and `packages/eslint-config`. The other packages reserve names for database and Redis access, shared types, financial math, configuration, and logging.

## Local configuration

Environment overrides are optional. See `.env.example` for supported settings. Keep credentials in local environment files. Commit dependency changes together with `bun.lock`.
