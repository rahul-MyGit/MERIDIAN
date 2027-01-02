import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/client";

export function createDatabase(connectionString: string) {
    return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
export type { Prisma } from "./generated/client";
