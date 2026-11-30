import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // `npm run test:coverage` (and CI) measure the server and shared code the tests exercise. The client's 3D
    // scene needs a browser, so it isn't counted; its pure modules are tested directly.
    coverage: {
      provider: 'v8',
      include: ['server/src/**/*.ts', 'shared/**/*.ts'],
      exclude: ['server/src/index.ts'], // only reads .env and calls createApp(), which the tests run directly
      reporter: ['text-summary', 'json-summary', 'html'],
      reportsDirectory: 'coverage',
      // A floor a few points under today's numbers (lines 88.9%, branches 72.0% on 2026-11-29): a real drop fails CI.
      thresholds: { lines: 85, statements: 80, functions: 82, branches: 68 },
    },
  },
});
