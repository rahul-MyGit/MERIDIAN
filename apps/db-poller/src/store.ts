import { claim } from "./receipts";
import type { createDatabase } from "@meridian/db";
import type { Batch } from "./batch";
import { saveBalances } from "./balances";
import { saveOrders } from "./orders";
import { saveFills } from "./fills";
import { savePositions } from "./positions";
import { saveLedger } from "./ledger";
import { saveFunding } from "./funding";
import { saveLiquidations } from "./liquidations";
import { saveInsurance } from "./insurance";

export type Database = ReturnType<typeof createDatabase>;

export async function store(db: Database, batch: Batch[], paper: boolean) {
    await db.$transaction(
        async (tx) => {
            for (const { events } of await claim(tx, batch)) {
                await saveBalances(tx, events, paper);
                await saveOrders(tx, events);
                await saveFills(tx, events);
                const position = await savePositions(tx, events);
                const ledger = await saveLedger(tx, events);
                await saveFunding(tx, events, position);
                await saveLiquidations(tx, events, position, ledger);
                await saveInsurance(tx, events, ledger);
            }
        },
        { timeout: 30000 },
    );
}
