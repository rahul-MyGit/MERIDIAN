# Meridian

Meridian is a paper trading engine for perpetual futures built with TypeScript and Bun. Each trader uses one collateral balance across BTCUSD, ETHUSD and SOLUSD.

![Planned system design. Orders from the backend and mark prices share a Redis command stream. The event publisher reads engine events and sends live updates through Redis Pub/Sub to the WebSocket server. The database worker reads events independently.](assets/readme/overview.png)

[Full-size diagram](assets/readme/overview.png)

## Try a match

Use Bun 1.3.14 and Node.js 22.12+ from the repository root. This example runs in memory without Docker.

```sh
bun install --frozen-lockfile
bun run test apps/engine/matching.test.ts -t "matches price then FIFO"
```

The [test](apps/engine/matching.test.ts) submits a buy for 3 BTC with a $102 limit. The book has two 1 BTC sell orders at $100 and one 2 BTC sell order at $101.

The two $100 orders fill in arrival order. The buyer gets the last 1 BTC at $101, leaving 1 BTC on the book.

## Run the engine

With Docker Compose v2.17+ installed, start the local services and the engine.

```sh
bun run infra:up
bun run --cwd apps/engine serve
```

The engine accepts internal Redis commands for demo credits, mark prices, limit and market orders, and cancellations. Fresh marks trigger automatic paper liquidations. The feed schedules paper funding through that same command stream. The public API and trading interface are still in development.

### Start a price feed

New limit and market orders require a mark no more than five seconds old. Run one feed per environment in a second terminal. The default is off. Cancellations work during feed outages.

```sh
MERIDIAN_FEED=binance bun run --cwd apps/binance-ws serve
```

For offline testing, use fixed prices instead. Simulation is disabled in production.

```sh
MERIDIAN_FEED=simulated MERIDIAN_SIM_BTCUSD=62500 bun run --cwd apps/binance-ws serve
```

<details>
<summary>Price sources, freshness and ticker events</summary>

The live feed uses Binance USDⓈ-M Futures BTCUSDT, ETHUSDT and SOLUSDT as reference prices for the corresponding paper USD markets. It assumes USDT parity with USD. Mark and index prices arrive together every second. The simulator uses the same price for both. Override `MERIDIAN_SIM_BTCUSD`, `MERIDIAN_SIM_ETHUSD` and `MERIDIAN_SIM_SOLUSD` (defaults 60000, 3000 and 150). Set `MERIDIAN_SIM_INTERVAL_MS` from 100 to 5000 (default 1000).

Orders and prices enter the same Redis command stream. The engine rejects future, duplicate, out-of-order and older-than-five-second prices. If any market stalls, the feed reconnects with delays from 500 ms to 30 seconds. Keep the feed and Redis clocks synchronized. After an outage, a fresh price allows new orders. Retrying an earlier command returns its original result.

Each accepted price and each internal trade emits `ticker.updated`. The mark and index retain their source timestamp. Only a fill changes the last trade price and time. Missing values are null. Use an isolated Redis environment on upgrade because ticker events change replay output.

</details>

## Current engine

![Orders, cancellations, mark prices and demo credits enter one Redis stream. One engine manages collateral and matches orders, then publishes events.](assets/readme/architecture.png)

[Engine source](apps/engine/src) · [Matching rules](apps/engine/src/matching/plan.ts)

## Scaling by market

Today, one process handles every market. If a busy market needs its own engine, the proposed design keeps **one writer per account** and **one writer per order book**.

![Planned limit order flow. The account engine rejects orders or reserves collateral. Each market engine reads orders and prices in sequence, checks approvals and reports results to the account engine.](assets/readme/future.png)

[Open full size](assets/readme/future.png)

Suppose a trader has **$100** and submits BTC and ETH orders at the same time. If BTC reserves $80 first, only $20 remains. The account engine rejects an ETH order that needs $70 before it reaches the ETH book.

Each market would process orders, cancellations and mark prices in stream order. The account engine would apply fills and release unused collateral only after confirming the final outcome. A timeout alone would leave the hold in place.

## Developer reference

<details>
<summary>Order matching, market depth and isolated margin</summary>

### Matching behavior

- Send version 1 commands through `ExchangeStreams.request`. Supply a unique command ID and correlation ID, Unix milliseconds for receipt and expiry, and a stable client order ID. The returned batch is for internal consumers. Never forward it wholesale to a trader.
- A limit order trades at resting prices in price-time order, then rests any eligible remainder. Market orders use the latest mark (at most five seconds old) as the slippage reference. The bound is inclusive. A market order never rests. No eligible liquidity rejects the request, and a partially executed market order cancels the unmatched remainder.
- An order that reaches its own account stops there. Earlier trades stand and the residual is cancelled. A cancellation requires the original account and market. An unknown or unauthorized cancellation returns the same error.
- The engine validates seed tick, lot and leverage limits, plans executions and reserves collateral before mutating the book. It rounds cumulative margin once per order and consumes only the difference on each fill.
- Run `bun run --cwd apps/engine benchmark` for 5,000 paired resting and crossing limit orders. This includes in-memory validation, accounting, matching and event creation. It excludes Redis, HTTP, network and database latency.

#### Integration test

To test the built engine against a **disposable local Redis instance** on port 56381, run the following from the repository root. This writes test and production namespace fixtures to that instance.

```sh
bun run build
TEST_REDIS=1 MERIDIAN_REDIS_PORT=56381 bun run --cwd apps/engine scripts/check-runtime.ts
```

### Market depth

Each market has separate ordered bid and ask trees. Prices are bigint fixed-point units, bids descend and asks ascend. Resting orders keep FIFO priority at each price, even after partial fills. Every successful mutation returns the next per-market sequence and **absolute** level quantity. Zero removes a level. Replace local depth with a fresh snapshot after any gap. Build a match plan before changing a book during traversal.

### Paper collateral

The engine initializes account balances at zero. Its internal `demo.credit` command is enabled only in development and test environments. Use a fresh command ID for each intended credit and repeat the original command on retry. Redis producers must be trusted.

The account owner serializes reservations across markets. Fills move collateral from reserved to position margin. Cancellation releases only the remaining hold. Each movement records two opposite in-memory ledger entries. Reconciliation checks ledger totals, open position margin and outstanding holds.

### Isolated margin

The wallet funds each market separately. A voluntary closing loss cannot exceed the position margin released by that fill. Spare wallet balance and other positions cannot cover a shortfall. New exposure requires equity above maintenance at the current mark. The engine checks both counterparties before committing a sweep.

These [paper limits](apps/engine/src/risk.ts) are provisional. Orders start at one lot and are capped at 100 BTC, 1,000 ETH or 10,000 SOL with up to 10× leverage. The USD cap is $1 million per order and $2 million of projected exposure per account and market at the mark, including resting orders on the same side.

Maintenance applies progressively to marked notional. The first $50,000 costs 0.5%, the next $200,000 costs 1% and the remainder costs 2%. For example, a $60,000 position requires $350 in maintenance margin.

`Engine.risk(accountId, marketId)` reports equity, maintenance, and the first adverse price ticks at which equity reaches maintenance or zero. A position at or below maintenance can still reduce within its isolated margin. Use a fresh Redis namespace when upgrading because older order decisions can differ on replay.

### Paper funding

Run the engine and one price feed with the same settings. The feed submits `funding.settle` after the first mark of each UTC interval. The default interval is eight hours (`MERIDIAN_FUNDING_INTERVAL_MS=28800000`). The default cap is ±0.75% per interval (`MERIDIAN_FUNDING_CAP_BPS=75`). Use intervals from 1,000 to 86,400,000 ms and caps from 0 to 10,000 basis points. Keep settings fixed for replay and use a fresh Redis namespace when changing them.

The engine time-weights `(mark − index) / index` using source timestamps, then caps the average. Open positions at the settlement command pay or receive funding based on the latest fresh mark. For example, a positive 0.1% rate on $10,000 of notional transfers $10 from long margin to short margin. Negative rates reverse the transfer. The simulator uses identical marks and indexes, so its rate is zero.

The engine settles each market and boundary once. It records missed windows, incomplete price coverage and gaps over five seconds without backcharging. If a payer lacks isolated margin or a credit would exceed the balance limit, the entire market interval is skipped. Payment totals balance before any transfer. The engine checks liquidation risk again after applying payments.

Redis stores `funding.settled`, `funding.skipped` and signed `funding.payment` events. Read account payments with `ExchangeStreams.fundingHistory(accountId, after)` and follow the cursor until null. The database worker also records settlements and payments in PostgreSQL.

### Fees and collateral

The provisional rates are 2 basis points for makers, 5 for takers and 25 for liquidations. Configure them with `MERIDIAN_MAKER_BPS`, `MERIDIAN_TAKER_BPS` and `MERIDIAN_LIQUIDATION_BPS` (whole basis points from 0 to 10,000). Use a fresh Redis namespace when changing fees or upgrading from fee-free replay.

Resting orders reserve maker fees alongside margin. Cancellation releases the unused amount. Takers pay on filled notional and can use proceeds from closing a position. An order that crosses and then rests changes fee roles for its remaining quantity. The engine validates the full sweep before applying any fill.

`Engine.feeBalances()` returns separate maker revenue, taker revenue and insurance balances. Reconciliation checks market exposure, open costs against the PnL clearing balance, reservations, isolated margin and the zero-sum journal including protocol accounts.

### Paper liquidations

On each fresh mark, the engine checks indexed long and short thresholds against exact isolated equity. It cancels all affected traders’ resting orders in that market before matching any liquidation. Orders in other markets stay open.

With positive equity the first attempt targets half the position, rounded down to lots with a one-lot minimum. At zero or negative equity the target is the full position. The engine takes one resting order at a time in price-time order, rechecking maintenance after each fill. If the position remains unsafe after the first fill, the next attempt targets the remainder.

Each attempt produces a `liquidation.updated` summary per affected position. The status is `closed` when flat, `reduced` when the remaining position is safe, or `pending` when execution stops while still unsafe. A thin book, a failed maker risk check or a loss beyond isolated margin can leave exposure open. The engine retries on the next fresh mark if the position is still unsafe. A deficit left after book execution can trigger auto-deleveraging.

Forced orders pay a liquidation fee in place of a taker fee. The insurance fund receives at most the isolated margin released plus realized PnL, floored at zero for each fill. The summary reports estimated and collected fees separately. Redis persists the summary in the same event batch as the trades. `ExchangeStreams.liquidationHistory(accountId, after)` reads up to 100 stream entries per page. Follow `next` until null, including on empty pages. The database worker records every attempt, including pending attempts with no fills.

### Insurance and auto-deleveraging

Insurance can cover a forced fill at the mark or better. If the remaining loss at the mark exceeds both isolated margin and insurance, the engine ranks profitable opposite positions by profit relative to isolated margin. It closes equal quantities at the mark, uses available insurance first and deducts the shortfall from the counterparty’s realized profit. A pair that cannot cover its loss is skipped. Unresolved exposure stays pending.

These reductions leave the last trade price unchanged. Each participant gets a separate `adl.executed` record in `ExchangeStreams.adlHistory(accountId, after)`. The private notice payload is ready for the WebSocket gateway. Live delivery is pending.

### Positions and PnL

Each account has one net position per market. Same-side fills increase size at a weighted average entry. Opposite fills release proportional margin and settle realized PnL against an internal clearing account. An immediate close needs no new margin but must cover its trading fee. Resting quantities and new exposure still require collateral up front. The engine checks a closing limit order against its limit price before it rests and rechecks balances at execution. If any fill would overdraw a balance, the engine rejects the incoming order before changing the book. A resting order that fails risk checks after a price move can block matching until the trader cancels it or conditions recover.

A `position.updated` event with zero quantity closes a position. A reversal emits the close followed by a new position with its own entry and realized PnL. Mark updates revalue open positions in that market without moving collateral. Gross realized PnL excludes fees and insurance adjustments.

Use a fresh Redis environment for this engine version. Replaying older fills against saved event batches can conflict because fills now emit position events.

</details>

<details>
<summary>Redis streams, retries and recovery</summary>

### Engine process

Start Redis with `bun run infra:up`, then run `bun run --cwd apps/engine serve`. Run one engine per environment. Send SIGUSR2 for the applied stream cursor and counters, SIGTERM or SIGINT for a graceful stop.

The engine processes one input at a time, remembers its first processing timestamp in Redis and publishes a deterministic event batch before advancing. It replays from the beginning on restart. Keep the full input, timestamps and retry records together. Until versioned snapshots exist, use an isolated environment for incompatible behavior changes. A failed publish or conflicting replay stops the process. Investigate before restarting.

### Persist engine events

After starting the local services, run one database worker in a separate terminal. Give each engine environment its own PostgreSQL database and Redis stream history.

```sh
bun run db:generate
bun run --cwd apps/db-poller serve
```

**Upgrading an existing paper environment** — Older balance events omit the ledger transfers needed for reconciliation. Start with a fresh Redis namespace and a matching empty, migrated database. Preserve old streams separately. Replaying old commands against their existing output keys can produce conflicting retries.

The worker drains pending deliveries before reading new ones. It groups up to 500 events per transaction and keeps each command together, even if a single command exceeds that target. Orders, fills, reservations, balances, positions, journal entries, funding, liquidations and insurance movements commit with their event receipts. Redis acknowledgements follow the commit. Replaying the same delivery leaves balances unchanged.

Malformed records go to `QuarantinedEvent` before acknowledgement. A sequence gap or conflicting replay stops the worker so later events cannot overwrite incomplete state. Inspect the quarantined stream ID and recover the missing history before resuming. Transient failures retry up to five times.

Run the read-only reconciliation report while the worker is running or after shutdown.

```sh
bun run --cwd apps/db-poller reconcile
```

The report gives the last committed sequence, mismatched accounts, unbalanced markets, ledger net, insurance difference and quarantine count. It exits with a nonzero status if any check fails. Compare the sequence with the engine to check for lag.

### Redis streams

Use one `ExchangeStreams` instance per reading loop. Each has a dedicated blocking connection and a separate writer. Orders, prices and funding share `meridian:<environment>:commands`. Read from `0-0` on cold start and advance the cursor only after successful handling. The events stream contains one validated batch per command. Treat an entire batch as internal data, which may include multiple accounts.

Retry an unknown outcome with the identical command ID, correlation ID and payload. A matching retry reuses the original stream entry and result. A changed payload conflicts. Transport failures can also leave an unknown outcome. Use different consumer groups for independent downstream jobs. Commit each batch before acknowledgement, and scan pending work with `reclaim` until its cursor returns to `0-0`.

There is no automatic trimming. Keep commands until covered by a verified snapshot and all replay readers. Keep outputs until all required consumers have committed them, including pending deliveries. Keep deduplication records across the full retry and replay windows. This grows memory until retention and snapshots are implemented.

Run `TEST_REDIS=1 bun run test packages/redis` against a disposable Redis 7 instance. Tests use unique namespaces and leave stream records for inspection. Set `MERIDIAN_REDIS_PORT` to select its local port.

</details>

<details>
<summary>Local services, ports and database setup</summary>

### Local infrastructure

The first startup downloads the images and creates two named volumes. Compose waits for both services to pass their health checks. Prisma then applies pending migrations, and a Bun script checks the TimescaleDB extension and sends Redis a PING.

| Service                        | Host address      | Compose address |
| ------------------------------ | ----------------- | --------------- |
| PostgreSQL 16 with TimescaleDB | `127.0.0.1:55433` | `postgres:5432` |
| Redis 7                        | `127.0.0.1:56380` | `redis:6379`    |

Only the loopback interface exposes these ports. Containers on the Compose network use the service names. The local PostgreSQL user and database are both `meridian`. Redis runs without authentication. Keep these settings on a trusted development machine.

| Command                                 | Purpose                                                       |
| --------------------------------------- | ------------------------------------------------------------- |
| `bun run infra:up`                      | Start services, migrate PostgreSQL and check both connections |
| `bun run infra:status`                  | Show containers, published ports and health                   |
| `bun run infra:check`                   | Check connectivity from the host                              |
| `bun run db:migrate`                    | Apply committed migrations to the running local database      |
| `bun run infra:down`                    | Remove containers and the network while keeping data volumes  |
| `docker compose logs -f postgres redis` | Follow service logs                                           |

PostgreSQL data and Redis append-only files survive container recreation. Redis syncs the append-only file to disk every second, so a sudden host failure can lose recent writes. It uses `noeviction` to prevent memory pressure from evicting keys.

Local port overrides must be decimal integers from 1 through 65535. To change a host port or set a local database password, copy `.env.example` to `.env` in the repository root and edit it before first startup. PostgreSQL initializes the password only when the data volume is empty. Editing the file later does not rotate an existing password.

### Exchange database

The schema and migration history live in `packages/prisma-db/prisma`. Use `bun run db:generate` to regenerate the typed client in `packages/db/generated`. The type check does this automatically. Server code can import `createDatabase` from `@meridian/db` and supply a PostgreSQL connection string.

After `bun run infra:up`, run `bun run db:check` to exercise the database constraints in a transaction that rolls back its fixtures. Apply migrations with `bun run db:migrate` to preserve the PostgreSQL checks and triggers.

- Monetary fields use `NUMERIC(82,18)`. Pass decimal strings to Prisma and use `toFixed()` on returned Decimal values to avoid floating-point conversion.
- An account can have one open position per market. Closed positions retain funding and liquidation history. Each reservation belongs to an order, which identifies the account.
- Insert a ledger transaction and its signed entries together. Number entries from 1 through `entryCount` (default 2). The database checks that the sum is zero at commit. Corrections require a new transaction.
- Processed event IDs are unique per consumer. Snapshots record the stream cursor, sequence, version, storage location and checksum.

The migration seeds these provisional paper-trading settings once.

| Market | Price tick | Quantity lot | Maximum leverage |
| ------ | ---------- | ------------ | ---------------- |
| BTCUSD | 0.10       | 0.001        | 10×              |
| ETHUSD | 0.01       | 0.01         | 10×              |
| SOLUSD | 0.001      | 0.1          | 10×              |

</details>

<details>
<summary>Workspace, tests and build commands</summary>

### Development

Workspace checks run without Docker by default. Start Redis before running the engine. Run all applications in watch mode with `bun run dev`. To work on just the engine, run

```sh
bun run dev --filter=@meridian/engine
```

Edit `apps/engine/src/index.ts` to see Bun restart the entry point. Press Ctrl+C to stop watching.

| Command                | Purpose                                                           |
| ---------------------- | ----------------------------------------------------------------- |
| `bun run start`        | Build and start all entry points, including the persistent engine |
| `bun run build`        | Bundle application entry points into each app's `dist/` directory |
| `bun run typecheck`    | Check TypeScript across the workspace without emitting files      |
| `bun run lint`         | Run ESLint with zero warnings allowed                             |
| `bun run format`       | Apply Prettier formatting                                         |
| `bun run format:check` | Check formatting without writing changes                          |
| `bun run test`         | Run Vitest once                                                   |
| `bun run check`        | Run all checks and build the applications                         |

### Workspace layout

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

Shared tooling lives in `packages/typescript-config` and `packages/eslint-config`. The Prisma schema and versioned SQL migrations live in `packages/prisma-db/prisma`. Commit dependency changes together with `bun.lock`.

</details>

<details>
<summary>Message contracts and financial math</summary>

### Shared contracts

| Package                  | Responsibility                                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `@meridian/types`        | Trading schemas and inferred types for markets, orders, fills, positions, accounts, and reservations            |
| `@meridian/shared-types` | Engine commands and events, API payloads, WebSocket subscriptions and updates, error codes, and UUID generation |
| `@meridian/config`       | Validate runtime settings and local database and Redis configuration                                            |
| `@meridian/logger`       | Write structured JSON logs with service names and optional correlation IDs                                      |

A client can validate a limit order before sending it.

```ts
import { createId, createOrderRequest } from '@meridian/shared-types';

const order = createOrderRequest.parse({
  clientOrderId: createId(),
  marketId: 'BTCUSD',
  type: 'limit',
  side: 'buy',
  quantity: '0.01',
  price: '62500.50',
  leverage: 2,
});
```

Prices, quantities, and balances travel as decimal strings to preserve precision. Market orders take a `slippageBps` bound in place of `price`. Account identity belongs to the authenticated session. Order requests and private subscriptions reject client-supplied account IDs.

Engine commands, events, and WebSocket updates use schema version `1`. Times are Unix milliseconds. Keep the same `clientOrderId` when retrying a submission. A command has its own `commandId`, and each resulting event has a distinct `eventId`. Use `correlationId` to trace the request across services.

Run `bun run test apps/tests/contracts.test.ts` to check the message examples and rejection cases. Set `LOG_LEVEL` to `debug`, `info` (default), `warn`, or `error` to filter the engine log.

### Financial math

`@meridian/math` uses 18 decimal places for prices, quantities and collateral. Convert contract strings with `parseDecimal` and `formatDecimal`. Inputs beyond 18 fractional digits are rejected. Use `serializeAmounts` on objects where every bigint represents a fixed-point amount. Keep raw step counts and sequence numbers separate.

For linear USD contracts, pass integer leverage and maintenance rates in whole basis points. Margin calculations round up. Notional, weighted entry price and gross PnL round to the nearest unit with ties away from zero. PnL excludes fees and funding. Use the original fills for weighted averages to avoid accumulating rounding errors.

```ts
import { formatDecimal, initialMargin, parseDecimal, toSteps } from '@meridian/math';

const price = parseDecimal('62500.50');
const quantity = parseDecimal('0.01');
toSteps(price, parseDecimal('0.10')); // 625005 ticks
toSteps(quantity, parseDecimal('0.001')); // 10 lots
formatDecimal(initialMargin({ price, quantity }, 5n)); // "125.001"
```

Run `bun run test packages/math` for precision, rounding and trading examples.

</details>
