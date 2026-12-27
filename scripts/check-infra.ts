import { RedisClient, SQL } from 'bun';
import { databaseUrl } from '../packages/prisma-db/local';

const sql = new SQL(databaseUrl, { connectionTimeout: 5 });
const redis = new RedisClient(`redis://127.0.0.1:${process.env.MERIDIAN_REDIS_PORT || '56380'}`, {
  autoReconnect: false,
  connectionTimeout: 5000,
});

try {
  const [extension] = await sql`
    SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'
  `;
  if (!extension) throw new Error('TimescaleDB is missing. Run bun run db:migrate.');
  console.info('PostgreSQL connected with TimescaleDB', extension.extversion);

  if ((await redis.ping()) !== 'PONG') throw new Error('Redis did not return PONG.');
  console.info('Redis connected');
} finally {
  redis.close();
  await sql.close();
}
