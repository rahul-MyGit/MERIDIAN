import { expect, it } from "vitest";
import { createId, type EngineCommand } from "@meridian/shared-types";
import { scale } from "@meridian/math";
import { AccountManager } from "./src/accounts";
import { Engine } from "./src/engine";

const accountId = createId();
const credit: EngineCommand = {
    type: "demo.credit",
    version: 1,
    accountId,
    commandId: createId(),
    correlationId: createId(),
    receivedAt: 1,
    data: { amount: "100" },
};

it("gates demo credits and applies each command once", () => {
    expect(new Engine().apply(credit, 1)[0]?.data).toMatchObject({ code: "UNAUTHORIZED" });
    const engine = new Engine(true);
    const result = engine.apply(credit, 1);
    expect(engine.apply(credit, 2)).toEqual(result);
    expect(result[0]?.data).toMatchObject({ available: "100" });
    expect(engine.apply({ ...credit, commandId: createId() }, 2)[0]?.data).toMatchObject({
        available: "200",
    });
});

it.each([true, false])("serializes competing BTC and ETH holds (BTC first %s)", (btcFirst) => {
    const accounts = new AccountManager();
    accounts.creditDemo(accountId, credit.commandId, 100n * scale);
    const btc = () => accounts.reservations.reserve(accountId, "btc", "BTCUSD", 80n * scale);
    const eth = () => accounts.reservations.reserve(accountId, "eth", "ETHUSD", 70n * scale);
    expect(btcFirst ? [btc(), eth()] : [eth(), btc()]).toEqual([true, false]);
    expect(accounts.read(accountId)).toMatchObject({
        available: btcFirst ? "20" : "30",
        reserved: btcFirst ? "80" : "70",
    });
    expect(accounts.reconcile()).toBe(2);
});

it("moves only the consumed share and releases the remainder once", () => {
    const accounts = new AccountManager();
    const holds = accounts.reservations;
    expect(accounts.creditDemo(accountId, "seed", 100n * scale)).toBe(true);
    expect(accounts.creditDemo(accountId, "seed", 100n * scale)).toBe(false);
    expect(holds.reserve(accountId, "o", "BTCUSD", 80n * scale)).toBe(true);
    expect(holds.reserve(accountId, "o", "BTCUSD", 80n * scale)).toBe(false);
    expect(() => holds.reserve(accountId, "o", "ETHUSD", 80n * scale)).toThrow();
    expect(holds.consume("o", "f", 30n * scale)).toBe(true);
    expect(holds.consume("o", "f", 30n * scale)).toBe(false);
    expect(() => holds.consume("o", "f2", 51n * scale)).toThrow();
    expect(accounts.read(accountId)).toEqual({
        accountId,
        available: "20",
        positionMargin: "30",
        reserved: "50",
    });
    expect(holds.release("o")).toBe(true);
    expect(holds.release("o")).toBe(false);
    expect(holds.read("o").status).toBe("released");
    expect(accounts.read(accountId)).toEqual({
        accountId,
        available: "70",
        positionMargin: "30",
        reserved: "0",
    });
    expect(accounts.reconcile()).toBe(4);
});
