import { loadDatabaseConfig } from "@meridian/config";

const config = loadDatabaseConfig();
const database = new URL("postgresql://meridian@127.0.0.1/meridian");
database.port = String(config.port);
database.password = config.password;

export const databaseUrl = database.href;
