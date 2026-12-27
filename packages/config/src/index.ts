import { logLevels } from '@meridian/logger';
import { z } from 'zod';

const config = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(logLevels).default('info'),
});

export function loadConfig(env: Record<string, string | undefined> = process.env) {
  return config.parse(env);
}
