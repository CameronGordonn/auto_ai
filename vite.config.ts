import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const root = resolve(import.meta.dirname, 'client');
const api = process.env.API_PORT ?? '8787';

export default defineConfig({
  root,
  server: {
    port: 5173,
    proxy: {
      '/ws': { target: `ws://localhost:${api}`, ws: true },
      '/api': `http://localhost:${api}`,
      '/fonts': `http://localhost:${api}`,
    },
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    rolldownOptions: {
      input: { main: resolve(root, 'index.html'), admin: resolve(root, 'admin.html'), forms: resolve(root, 'forms.html') },
    },
  },
});
