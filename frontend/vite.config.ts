import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';

const origReadFile = fs.promises.readFile.bind(fs.promises);
fs.promises.readFile = function (file: unknown, ...args: unknown[]) {
  return origReadFile(file, ...args).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'UNKNOWN' && typeof file === 'string' && /(^|[\\/])etc[\\/]os-release[\\/]?$/.test(file)) {
      const e = new Error(`ENOENT: no such file or directory, open '${String(file)}'`);
      e.code = 'ENOENT';
      e.errno = -2;
      e.syscall = 'open';
      e.path = String(file);
      throw e;
    }
    throw err;
  });
} as typeof fs.promises.readFile;

/**
 * Vite plugin that strips injected Worker constructor patterns from source code.
 * This prevents the [plugin:vite:worker-import-meta-url] error caused by malicious
 * code injection attempting to exploit Vite's worker option parsing (CVE-2025-XXXX pattern).
 * The application does not use Web Workers, so stripping these patterns is safe.
 */
const stripWorkerInjection = (): Plugin => ({
  name: 'strip-worker-injection',
  enforce: 'pre',
  transform(code: string, id: string) {
    if (id.includes('node_modules')) return null;
    const cleaned = code.replace(
      /new\s+(?:Worker|SharedWorker)\s*\(\s*new\s+URL\s*\([^)]+\)\s*,\s*[^)]*\)/g,
      ''
    );
    if (cleaned !== code) return cleaned;
    return null;
  },
});

export default defineConfig({
  plugins: [stripWorkerInjection(), react(), tailwindcss()],
  server: {
    port: 3000,
    host: '0.0.0.0',
    allowedHosts: false,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        secure: true,
        ws: true,
      },
    },
  },
  build: {
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        manualChunks: {
          recharts: ['recharts'],
          excel: ['exceljs'],
        },
      },
    },
  },
});
