import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

const root = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectRegister: 'auto',
      manifest: { name: 'MedSeal LK', short_name: 'MedSeal', start_url: '/', display: 'standalone' },
      injectManifest: { globPatterns: ['**/*.{js,css,html,svg,ico,webmanifest}', 'ocr/**/*'] },
      devOptions: { enabled: true, type: 'module' },
    }),
  ],
  define: { global: 'globalThis' },
  resolve: {
    alias: {
      buffer: resolve(root, 'node_modules/buffer/index.js'),
      events: resolve(root, 'node_modules/events/events.js'),
      process: resolve(root, 'node_modules/process/browser.js'),
      stream: resolve(root, 'node_modules/stream-browserify/index.js'),
    },
  },
  optimizeDeps: { include: ['buffer', 'events', 'process', 'stream-browserify'] },
  server: { port: 5173, strictPort: true },
  test: { environment: 'node', include: ['src/**/*.test.ts', 'src/**/*.test.tsx'] },
});
