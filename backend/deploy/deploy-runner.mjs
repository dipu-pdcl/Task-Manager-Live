/**
 * Deployment Runner
 * 
 * Comprehensive deployment script that:
 * 1. Takes automatic backup before changes
 * 2. Runs only pending migrations
 * 3. Verifies data integrity after deployment
 * 4. Supports rollback on failure
 * 5. Logs all operations
 */

import { db } from './src/db.js';
import { 
  runMigrations, 
  rollbackMigration, 
  verifyIntegrity, 
  createBackup,
  ensureMigrationSystem,
  getPendingMigrations
} from './src/migrations/index.mjs';

class DeploymentRunner {
  constructor(options = {}) {
    this.dryRun = false;
    this.force = false;
    this.rollbackVersion = null;
    this.verifyOnly = false;
    this.backupOnly = false;
    this.startTime = Date.now();
    this.results = { applied: [], failed: [], errors: [] };
  }

  async run(options = {}) {
    this.dryRun = options.dryRun || false;
    this.force = options.force || false;
    this.rollbackVersion = options.rollback || null;
    this.verifyOnly = options.verify || false;
    this.backupOnly = options.backupOnly || false;
    this.startTime = Date.now();
    this.results = { applied: [], failed: [], errors: [] };

    try {
      await this.runDeployment();
    } catch (error) {
      console.error('\nDeployment failed:', error.message);
      process.exit(1);
    }
  }

  async runDeployment() {
    // Initialize migration system
    const { ensureMigrationSystem, ensureMigrationDirs, getPendingMigrations, runMigrations, rollbackMigration, verifyIntegrity, createBackup } = await import('./src/migrations/index.mjs');
    
    // Initialize migration system
    ensureMigrationSystem(db);
    const pending = getPendingMigrations(db);

    console.log('\n=== Deployment Started ===');
    console.log(`Timestamp: ${new Date().toISOString()}`);
    console.log(`Mode: ${this.dryRun ? 'DRY RUN' : 'LIVE'}`);
    console.log(`Pending migrations: ${pending.length}`);

    if (pending.length === 0) {
      console.log('No pending migrations. Database is up to date.');
      return { success: true, applied: 0 };
    }

    console.log('\nPending migrations:');
    for (const m of pending) {
      console.log(`  - ${m.version}`);
    }

    if (this.dryRun) {
      console.log('\nDRY RUN - No changes will be made');
      return { success: true, applied: 0, dryRun: true };
    }

    // Create backup before any changes
    console.log('\nCreating backup...');
    const backup = this.createBackup();
    console.log(`Backup created: ${backup.path}`);

    // Run migrations
    const result = this.runMigrations();
    
    if (this.results.failed > 0) {
      console.error('\nMigration failed. Attempting rollback...');
      // Attempt rollback of failed migrations
      for (const failed of this.results.failed) {
        try {
          rollbackMigration(db, failed.version);
          console.log(`Rolled back: ${failed.version}`);
        } catch (e) {
          console.error(`Failed to rollback ${failed.version}:`, e.message);
        }
      }
      throw new Error('Migration failed, rollback attempted');
    }

    // Verify integrity after deployment
    console.log('\nRunning integrity checks...');
    const integrity = this.verifyIntegrity();
    
    if (!integrity.foreignKeys) {
      console.error('Integrity check failed:', integrity.fkErrors);
      throw new Error('Integrity check failed');
    }

    // Print summary
    const duration = Date.now() - this.startTime;
    console.log('\n=== Deployment Successful ===');
    console.log(`  Applied: ${this.results.applied.length}`);
    console.log(`  Duration: ${Date.now() - this.startTime}ms`);
    
    return { success: true, applied: this.results.applied.length };
  }

  runMigrations() {
    const { runMigrations } = require('./src/migrations/index.mjs');
    const result = runMigrations(db, { dryRun: false, stopOnError: true });
    
    this.results.applied = result.migrations;
    this.results.failed = result.failed;
    this.results.errors = result.errors;

    if (this.results.failed > 0) {
      throw new Error(`Migration failed: ${this.results.errors.map(e => e.error).join(', ')}`);
    }

    return result;
  }

  verifyIntegrity() {
    const { verifyIntegrity } = require('./src/migrations/index.mjs');
    const integrity = verifyIntegrity();
    
    console.log('\nIntegrity Check Results:');
    console.log(`  Foreign Keys: ${integrity.foreignKeys ? 'OK' : 'FAILED'}`);
    if (!integrity.foreignKeys) {
      console.error('  FK Errors:', integrity.fkErrors);
    }
    
    console.log('\nRow Counts:');
    for (const [table, count] of Object.entries(integrity.rowCounts)) {
      console.log(`  ${table}: ${count >= 0 ? count : 'ERROR'}`);
    }

    if (!integrity.foreignKeys) {
      throw new Error('Foreign key constraint violations detected');
    }
    
    return { success: true };
  }

  createBackup() {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupPath = `E:\\Task Manager - TEST\\backend\\data\\backups\\taskflow-backup-${Date.now()}.db`;
    
    // Use sqlite3 backup API
    const { db } = require('./src/db.js');
    db.exec(`VACUUM INTO '${require('path').resolve(require('path').dirname(require('url').fileURLToPath(import.meta.url)), '..', 'data', 'backups', `taskflow-backup-${Date.now()}.db`)}'`);
    
    // Actually create backup using VACUUM INTO
    const { db } = require('./src/db.js');
    const backupPath = `E:\\Task Manager - TEST\\backend\\data\\backups\\taskflow-backup-${Date.now()}.db`;
    require('fs').mkdirSync(require('path').dirname(backupPath), { recursive: true });
    db.exec(`VACUUM INTO '${backupPath}'`);
    
    return { path: backupPath, timestamp: new Date().toISOString() };
  }
}

export default new DeploymentRunner();