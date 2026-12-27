import { account, fill, marketId, order, position, priceUpdate } from "@meridian/types";
import { z } from "zod";
import { schemaVersion } from "./engine";

const action = z.enum(["subscribe", "unsubscribe"]);
export const subscription = z.union([
    z.strictObject({ action, channel: z.enum(["trades", "ticker"]), marketId }),
    z.strictObject({ action, channel: z.enum(["orders", "positions", "balance"]) }),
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
    update.extend({ channel: z.literal("ticker"), data: priceUpdate }),
    update.extend({ channel: z.literal("orders"), data: order }),
    update.extend({ channel: z.literal("positions"), data: position }),
    update.extend({ channel: z.literal("balance"), data: account }),
]);

export type Subscription = z.infer<typeof subscription>;
export type SocketUpdate = z.infer<typeof socketUpdate>;
