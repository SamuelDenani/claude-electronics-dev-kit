import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const PORT = Number(process.env.ELECTROWRIGHT_PORT ?? process.env.ELECTRONICS_KIT_PORT ?? 4747);

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'demo' ? [viteSingleFile()] : [])],
  build: { target: 'es2022', outDir: mode === 'demo' ? 'dist/demo' : 'dist/web', chunkSizeWarningLimit: 2000 },
  server: { host: '127.0.0.1', proxy: { '/live': { target: `ws://127.0.0.1:${PORT}`, ws: true }, '/mcp': `http://127.0.0.1:${PORT}`, '/api': `http://127.0.0.1:${PORT}` } },
}));
