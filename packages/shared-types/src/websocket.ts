import { account, fill, marketId, order, position, ticker } from "@meridian/types";
import { z } from "zod";
import { deleveraging, schemaVersion, type EngineEvent } from "./engine";

const action = z.enum(["subscribe", "unsubscribe"]);
export const subscription = z.union([
    z.strictObject({ action, channel: z.enum(["trades", "ticker"]), marketId }),
    z.strictObject({ action, channel: z.enum(["orders", "positions", "balance", "adl"]) }),
]);

const update = z.strictObject({ version: z.literal(schemaVersion), sequence: z.int().positive() });
export const socketUpdate = z.discriminatedUnion("channel", [
    update.extend({
        channel: z.literal("trades"),
        data: fill.pick({
            tradeId: true,
            marketId: true,
            takerSide: true,
            price: true,
            quantity: true,
            executedAt: true,
        }),
    }),
    update.extend({ channel: z.literal("ticker"), data: ticker }),
    update.extend({ channel: z.literal("orders"), data: order }),
    update.extend({ channel: z.literal("positions"), data: position }),
    update.extend({ channel: z.literal("adl"), data: deleveraging.omit({ accountId: true }) }),
    update.extend({ channel: z.literal("balance"), data: account }),
]);

export type Subscription = z.infer<typeof subscription>;
export type SocketUpdate = z.infer<typeof socketUpdate>;

// The gateway supplies the authenticated recipient. Never expose the paired
// account or forward the entire internal settlement batch to subscribers.
export function adlNotice(event: EngineEvent, recipient: string) {
    if (event.type !== "adl.executed") return;
    const { accountId, ...data } = event.data;
    if (accountId !== recipient) return;
    return socketUpdate.parse({
        version: schemaVersion,
        sequence: event.sequence,
        channel: "adl",
        data,
    });
}
