const database = new URL('postgresql://meridian@127.0.0.1/meridian');
database.port = process.env.MERIDIAN_DB_PORT || '55433';
database.password = process.env.MERIDIAN_DB_PASSWORD || 'meridian_local';

export const databaseUrl = database.href;
