import { defineConfig } from 'vite';

// base نسبي كي يعمل الموقع على مسار فرعي في GitHub Pages
// (مثال: https://user.github.io/CarCheck/)
export default defineConfig({
  base: './',
  build: {
    target: 'es2020',
    outDir: 'dist',
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
