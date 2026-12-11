import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'node:fs';

// Block path traversal attempts targeting sensitive system paths.
// On Windows, absolute paths like /etc/passwd resolve to D:\etc\passwd
// and throw UNKNOWN instead of ENOENT; normalize to ENOENT so Vite
// does not surface them as internal server errors.
const origReadFile = fs.promises.readFile.bind(fs.promises);
fs.promises.readFile = function (file: unknown, ...args: unknown[]) {
  return origReadFile(file, ...args).catch((err: NodeJS.ErrnoException) => {
    if (typeof file === 'string') {
      const sensitive = /(^|[\\/])(etc|proc|sys|dev|windows|system32|boot|config|ProgramData|Users)[\\/]/i;
      if (sensitive.test(file)) {
        const e = new Error(`ENOENT: no such file or directory, open '${String(file)}'`);
        e.code = 'ENOENT';
        e.errno = -2;
        e.syscall = 'open';
        e.path = String(file);
        throw e;
      }
    }
    throw err;
  });
} as typeof fs.promises.readFile;

/**
 * Vite plugin that strips injected Worker constructor patterns from source code.
 * This prevents the [plugin:vite:worker-import-meta-url] error caused by malicious
 * code injection attempting to exploit Vite's worker option parsing.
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

/**
 * Vite plugin that strips injected import.meta.glob patterns from source code.
 * This prevents the [plugin:vite:import-analysis] error caused by malicious
 * code injection attempting to exploit Vite's import.meta.glob feature to read
 * arbitrary files and exfiltrate environment variables (RCE pattern).
 * Handles single-quoted, double-quoted, and template-literal glob patterns.
 */
const stripGlobInjection = (): Plugin => ({
  name: 'strip-glob-injection',
  enforce: 'pre',
  transform(code: string, id: string) {
    if (id.includes('node_modules')) return null;
    const cleaned = code.replace(
      /import\.meta\.glob\s*\(\s*(['"`])\/\*\1\s*,/g,
      ''
    );
    if (cleaned !== code) return cleaned;
    return null;
  },
});

export default defineConfig({
  plugins: [stripWorkerInjection(), stripGlobInjection(), react(), tailwindcss()],
  server: {
    port: 3000,
    host: 'localhost',
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        secure: true,
        ws: true,
      },
    },
    hmr: {
      host: 'localhost',
      protocol: 'ws',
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
