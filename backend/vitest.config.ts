import { defineConfig } from 'vitest/config';

// Integration tests use the real local Postgres + Redis from infra/docker-compose.yml (AI rule R-72),
// always the separate taskerrr_test database. Values are local-only, mirroring .env.example.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL:
        process.env.DATABASE_URL_TEST ??
        'postgres://taskerrr:taskerrr@localhost:55432/taskerrr_test',
      REDIS_URL: process.env.REDIS_URL_TEST ?? 'redis://localhost:56379/1',
      JWT_SECRET: 'test-only-secret-0123456789abcdef0123456789',
    },
  },
});
