import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// base './' lets the built site run from any sub-path (GitHub Pages project
// sites) as well as the root of Cloudflare Pages / Netlify.
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  worker: { format: 'es' },
  build: { target: 'es2022', sourcemap: false },
  test: { include: ['test/unit/**/*.test.ts'], environment: 'node' },
});
