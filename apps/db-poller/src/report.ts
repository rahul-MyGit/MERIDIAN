import { createDatabase } from "@meridian/db";
import { databaseUrl } from "@meridian/prisma-db";
import { reconcile } from "./reconcile";

const db = createDatabase(databaseUrl);
try {
    const report = await reconcile(db);
    console.info(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
} finally {
    await db.$disconnect();
}
