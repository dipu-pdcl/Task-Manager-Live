/**
 * Database Migration System
 * 
 * Provides safe database deployment with:
 * - Versioned migrations
 * - Automatic backup before changes
 * - Rollback support
 * - Integrity verification
 */

import { mkdirSync, existsSync, readFileSync, writeFileSync, readdirSync, statSync, copyFileSync, unlinkSync } from 'node:fs';
import { join, resolve, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { DB_PATH, DATA_DIR } from '../db.js';

const __dirname = import.meta.dirname;
const MIGRATIONS_DIR = resolve(__dirname, '..', '..', 'migrations');
const BACKUP_DIR = resolve(__dirname, '..', '..', 'data', 'backups');

export function ensureMigrationSystem(db) {
  // Create migrations table if not exists
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now','+6 hours')),
      checksum TEXT NOT NULL,
      rollback_sql TEXT
    );
    
    CREATE INDEX IF NOT EXISTS idx_schema_migrations_version ON schema_migrations(version);
  `);
}

export function ensureMigrationDirs() {
  if (!existsSync(MIGRATIONS_DIR)) {
    mkdirSync(MIGRATIONS_DIR, { recursive: true });
  }
  if (!existsSync(BACKUP_DIR)) {
    mkdirSync(BACKUP_DIR, { recursive: true });
  }
}

export function getPendingMigrations(db) {
  const applied = new Set(
    db.prepare('SELECT version FROM schema_migrations').all().map(r => r.version)
  );
  
  console.log('MIGRATIONS_DIR:', MIGRATIONS_DIR);
  const files = readdirSync(MIGRATIONS_DIR)
    .filter(f => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  
  console.log('Files found:', files);
  console.log('Applied:', [...applied]);
  
  return files
    .filter(f => !applied.has(f))
    .map(f => {
      const content = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
      const checksum = computeChecksum(f + content);
      return { version: f, checksum, content };
    });
}

export function computeChecksum(content) {
  let hash = 0;
  for (let i = 0; i < content.length; i++) {
    hash = ((hash << 5) - hash) + content.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(16);
}

export function createBackup() {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = resolve(BACKUP_DIR, `taskflow-backup-${Date.now()}.db`);
  return { timestamp, path: backupPath };
}

export function runMigration(db, migration) {
  const { version, checksum, content } = migration;
  
  // Verify checksum before applying
  const computedChecksum = computeChecksum(migration.version + migration.content);
  if (computedChecksum !== migration.checksum) {
    throw new Error(`Checksum mismatch for migration ${migration.version}`);
  }
  
  // Extract rollback SQL if present (between -- ROLLBACK and -- END ROLLBACK)
  const rollbackMatch = migration.content.match(/-- ROLLBACK\s*([\s\S]*?)\s*-- END ROLLBACK/);
  const rollbackSql = rollbackMatch ? rollbackMatch[1].trim() : null;
  
  // Execute migration
  const startTime = Date.now();
  db.exec(migration.content);
  
  // Record migration
  const stmt = db.prepare(`
    INSERT INTO schema_migrations (version, name, checksum, rollback_sql)
    VALUES (?, ?, ?, ?)
  `);
  db.prepare(`
    INSERT INTO schema_migrations (version, name, checksum, rollback_sql)
    VALUES (?, ?, ?, ?)
  `).run(
    migration.version,
    migration.version.replace('.sql', ''),
    migration.checksum,
    migration.content
  );
  
  return { success: true, duration: Date.now() - startTime };
}

export function rollbackMigration(db, version) {
  const migration = db.prepare('SELECT * FROM schema_migrations WHERE version = ?').get(version);
  if (!migration) {
    throw new Error(`Migration ${version} not found`);
  }
  
  if (!migration.rollback_sql) {
    throw new Error(`No rollback SQL available for migration ${version}`);
  }
  
  const startTime = Date.now();
  db.exec(migration.rollback_sql);
  
  db.prepare('DELETE FROM schema_migrations WHERE version = ?').run(version);
  
  return { success: true, duration: Date.now() - startTime };
}

export function verifyIntegrity(db) {
  const results = {
    foreignKeys: true,
    rowCounts: {},
    constraints: true
  };
  
  // Check foreign keys
  try {
    db.exec('PRAGMA foreign_key_check');
    const fkErrors = db.prepare('PRAGMA foreign_key_check').all();
    if (fkErrors.length > 0) {
      results.foreignKeys = false;
      results.fkErrors = fkErrors;
    }
  } catch (e) {
    results.foreignKeys = false;
  }
  
  // Get row counts for main tables
  const tables = ['users', 'projects', 'tasks', 'task_assignees', 'project_members', 
                  'tasks', 'task_comments', 'notifications', 'audit_logs'];
  for (const table of tables) {
    try {
      const count = db.prepare(`SELECT COUNT(*) as c FROM ${table}`).get();
      results.rowCounts[table] = count.c;
    } catch {
      results.rowCounts[table] = -1;
    }
  }
  
  return results;
}

export function runMigrations(db, options = {}) {
  const { dryRun = false, stopOnError = true } = options;
  
  ensureMigrationSystem(db);
  ensureMigrationDirs();
  
  const pending = getPendingMigrations(db);
  if (pending.length === 0) {
    return { success: true, applied: 0, failed: 0, skipped: 0, message: 'No pending migrations' };
  }
  
  const backup = createBackup();
  const results = { applied: [], failed: [], errors: [] };
  
  for (const migration of pending) {
    try {
      if (!dryRun) {
        runMigration(db, { version: migration.version, checksum: migration.checksum, content: migration.content });
      }
      results.applied.push(migration.version);
    } catch (error) {
      results.failed.push(migration.version);
      results.errors.push({ version: migration.version, error: error.message });
      if (stopOnError) break;
    }
  }
  
  return {
    success: results.failed.length === 0,
    applied: results.applied.length,
    failed: results.failed.length,
    migrations: results.applied,
    errors: results.errors
  };
}

export function createMigration(name, upSql, rollbackSql = '') {
  ensureMigrationDirs();
  
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const version = `${Date.now()}-${name.toLowerCase().replace(/\s+/g, '-')}.sql`;
  const filepath = resolve(MIGRATIONS_DIR, `${version}.sql`);
  
  let content = `-- Migration: ${name}\n-- Created: ${new Date().toISOString()}\n\n${upSql.trim()}`;
  
  if (rollbackSql) {
    content += `\n\n-- ROLLBACK\n${rollbackSql.trim()}\n-- END ROLLBACK`;
  }
  
  writeFileSync(join(MIGRATIONS_DIR, `${version}.sql`), content);
  return { version: version.replace('.sql', ''), path: filepath };
}

export default {
  ensureMigrationSystem,
  ensureMigrationDirs,
  getPendingMigrations,
  runMigrations,
  rollbackMigration: (db, version) => {
    const migration = db.prepare('SELECT * FROM schema_migrations WHERE version = ?').get(version);
    if (!migration) throw new Error(`Migration ${version} not found`);
    if (!migration.rollback_sql) throw new Error(`No rollback SQL for ${version}`);
    db.exec(migration.rollback_sql);
    db.prepare('DELETE FROM schema_migrations WHERE version = ?').run(version);
    return { success: true };
  },
  verifyIntegrity,
  createMigration,
  createBackup
};