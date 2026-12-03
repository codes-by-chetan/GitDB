import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const rawPort = process.env['PORT']?.trim();
const backendPort = rawPort && Number.isFinite(Number(rawPort)) ? Number(rawPort) : 3000;
const backendTarget = `http://127.0.0.1:${backendPort}`;

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 5173,
    proxy: {
      '/admin': backendTarget,
      '/api': backendTarget,
      '/health': backendTarget,
      '/metrics': backendTarget,
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
