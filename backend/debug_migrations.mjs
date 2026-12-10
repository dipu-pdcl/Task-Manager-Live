import { readdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { db } from './src/db.js';

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), 'migrations');
console.log('MIGRATIONS_DIR:', MIGRATIONS_DIR);

const files = readdirSync(MIGRATIONS_DIR)
  .filter(f => f.endsWith('.sql'))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
console.log('Files:', files);

const applied = new Set(
  db.prepare('SELECT version FROM schema_migrations').all().map(r => r.version)
);
console.log('Applied:', [...applied]);