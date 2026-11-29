// Database connection settings for tooling and tests.
// Defaults match docker-compose.yml, so a fresh checkout works without a .env.

export interface DbSettings {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export function dbSettings(env: NodeJS.ProcessEnv = process.env): DbSettings {
  return {
    host: env['POSTGRES_HOST'] ?? '127.0.0.1',
    port: Number(env['POSTGRES_PORT'] ?? 5432),
    user: env['POSTGRES_USER'] ?? 'livetmap',
    password: env['POSTGRES_PASSWORD'] ?? 'livetmap',
    database: env['POSTGRES_DB'] ?? 'livetmap',
  };
}

export const migrationsDir = new URL('./migrations', import.meta.url).pathname;
