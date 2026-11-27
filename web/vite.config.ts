import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    port: 5173,
    // In development the API runs behind the local gateway (docker compose) on :8080.
    proxy: { '/api': 'http://localhost:8080' },
  },
  // assetsInlineLimit 0: fonts stay real files, because the CSP (font-src 'self') blocks data: URLs.
  build: { sourcemap: false, target: 'es2022', assetsInlineLimit: 0 },
  test: { include: ['src/**/*.test.ts'] },
});
