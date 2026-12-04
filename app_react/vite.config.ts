import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Electron 渲染层用 file:// 加载构建产物，必须用相对路径。
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true
  },
  resolve: {
    alias: { '@': path.resolve(__dirname, 'src') }
  },
  // 开发时由 Electron 加载 dev server；生产时加载 dist/index.html
  server: { port: 5173, strictPort: true }
});
