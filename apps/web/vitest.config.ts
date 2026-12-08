import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  test: {
    coverage: {
      include: ['src/**/*.{ts,tsx}'],
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
    },
    // ui/tokens.test.ts reads the token file as text to check contrast.
    css: { include: [/ui\/tokens\.css/] },
    environment: 'jsdom',
    restoreMocks: true,
    // Above the 5 s async-query timeout in src/test/setup.ts, so a failing
    // findBy reports Testing Library's error and DOM dump, not a bare timeout.
    testTimeout: 15_000,
    setupFiles: ['./src/test/setup.ts'],
  },
});
