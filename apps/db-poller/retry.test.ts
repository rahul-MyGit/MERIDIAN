import { expect, it, vi } from "vitest";
import { retry } from "./src/retry";

it("retries serialization conflicts but leaves constraint failures visible", async () => {
    const controller = new AbortController();
    const work = vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error(), { code: "P2034" }))
        .mockResolvedValue(undefined);
    await retry(work, controller.signal);
    expect(work).toHaveBeenCalledTimes(2);
    const failure = Object.assign(new Error("Duplicate"), { code: "P2002" });
    work.mockRejectedValue(failure);
    await expect(retry(work, controller.signal)).rejects.toBe(failure);
    expect(work).toHaveBeenCalledTimes(3);
});
