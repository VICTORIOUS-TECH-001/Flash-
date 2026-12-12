import react from '@vitejs/plugin-react';
import type { UserConfig } from 'vite';

const config = {
  plugins: [react()],
  root: '.',
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true },
      '/health': { target: 'http://127.0.0.1:8787', changeOrigin: true },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    restoreMocks: true,
  },
} satisfies UserConfig & { test: { environment: string; setupFiles: string[]; restoreMocks: boolean } };

export default config;
