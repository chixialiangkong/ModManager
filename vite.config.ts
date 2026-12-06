import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { starDevApiPlugin } from './scripts/vite-dev-api';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), starDevApiPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@shared': path.resolve(__dirname, 'shared'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ['**/release/**', '**/.star-dev-data/**'],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
