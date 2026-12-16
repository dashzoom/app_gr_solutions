import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/*/test/**/*.test.ts',
      'connectors/*/test/**/*.test.ts',
      'apps/*/test/**/*.test.ts',
    ],
    // Os testes de banco precisam de um Postgres (npm run db:up) e são pulados sem ele.
    testTimeout: 20000,
  },
});
