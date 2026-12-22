import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relatieve paden: de build werkt ook in een submap, bv. GitHub Pages.
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  test: { environment: 'jsdom', include: ['tests/**/*.test.ts'] },
});
