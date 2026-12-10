import { readdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { db } from './src/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
console.log('__filename:', __filename);
console.log('__dirname:', __dirname);

const MIGRATIONS_DIR = resolve(__dirname, 'migrations');
console.log('MIGRATIONS_DIR:', MIGRATIONS_DIR);

const files = readdirSync(MIGRATIONS_DIR)
  .filter(f => f.endsWith('.sql'))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
console.log('Files:', files);

const applied = new Set(
  db.prepare('SELECT version FROM schema_migrations').all().map(r => r.version)
);
console.log('Applied:', [...applied]);

const pending = files
  .filter(f => !applied.has(f))
  .map(f => f);
console.log('Pending:', pending);