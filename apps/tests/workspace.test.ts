import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

it("keeps workspace names unique and prevents accidental publication", () => {
    const names = new Set<string>();

    for (const root of ["apps", "packages"]) {
        for (const entry of readdirSync(root, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules")
                continue;

            const path = join(root, entry.name, "package.json");
            const manifest = JSON.parse(readFileSync(path, "utf8"));
            expect(manifest.private, path).toBe(true);
            expect(manifest.name, path).toMatch(/^@meridian\/.+/);
            expect(names.has(manifest.name), path).toBe(false);
            names.add(manifest.name);
        }
    }
});
