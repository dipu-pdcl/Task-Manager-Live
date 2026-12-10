/**
 * Production Deployment Script
 * 
 * Safe database deployment with:
 * - Automatic backup before changes
 * - Incremental migrations only
 * - Integrity verification
 * - Rollback support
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

async function main() {
  const args = process.argv.slice(2);
  const options = {
    dryRun: process.argv.includes('--dry-run'),
    force: process.argv.includes('--force') || process.argv.includes('-f'),
    rollback: process.argv.find(a => a.startsWith('--rollback='))?.split('=')[1],
    verify: process.argv.includes('--verify'),
    backupOnly: process.argv.includes('--backup-only'),
    list: process.argv.includes('--list')
  };

  // Initialize migration system
  ensureMigrationSystem(db);
  
  const pending = getPendingMigrations(db);
  console.log('\n=== Database Deployment ===');
  console.log(`Timestamp: ${new Date().toISOString()}`);
  console.log(`Mode: ${options.dryRun ? 'DRY RUN' : 'LIVE'}`);
  console.log(`Pending migrations: ${pending.length}`);

  if (pending.length > 0) {
    console.log('\nPending migrations:');
    for (const m of pending) {
      console.log(`  - ${m.version}`);
    }
  } else {
    console.log('No pending migrations. Database is up to date.');
  }

  // Handle special operations
  if (process.argv.includes('--list')) {
    return;
  }

  if (process.argv.includes('--verify')) {
    console.log('\nRunning integrity checks...');
    const integrity = verifyIntegrity(db);
    console.log(`Foreign Keys: ${integrity.foreignKeys ? 'OK' : 'FAILED'}`);
    if (!integrity.foreignKeys) {
      console.error('FK Errors:', integrity.fkErrors);
      process.exit(1);
    }
    console.log('\nRow Counts:');
    for (const [table, count] of Object.entries(integrity.rowCounts)) {
      console.log(`  ${table}: ${count >= 0 ? count : 'ERROR'}`);
    }
    return;
  }

  if (process.argv.includes('--backup-only')) {
    console.log('Creating backup...');
    const backup = createBackup();
    console.log(`Backup created: ${backup.path}`);
    return;
  }

  // Rollback
  const rollbackArg = process.argv.find(a => a.startsWith('--rollback='));
  if (rollbackArg) {
    const version = rollbackArg.split('=')[1];
    if (!version) {
      console.error('Usage: --rollback=<version>');
      process.exit(1);
    }
    console.log(`Rolling back migration: ${version}`);
    rollbackMigration(db, version);
    console.log(`Successfully rolled back migration: ${version}`);
    return;
  }

  // Dry run
  if (options.dryRun) {
    console.log('\nDRY RUN - No changes will be made');
    return;
  }

  // Confirmation
  if (!process.argv.includes('--force') && !process.argv.includes('-f')) {
    console.log('\nThis will apply database migrations.');
    const readline = await import('readline');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise(resolve => rl.question('Continue? (y/N): ', resolve));
    rl.close();
    if (answer.toLowerCase() !== 'y') {
      console.log('Deployment cancelled');
      return;
    }
  }

  // Create backup
  console.log('\nCreating backup...');
  const backup = createBackup();
  console.log(`Backup created: ${backup.path}`);

  // Run migrations
  console.log('\nApplying migrations...');
  const startTime = Date.now();
  const result = runMigrations(db, { dryRun: false, stopOnError: true });

  console.log('\n--- Deployment Summary ---');
  console.log(`  Applied: ${result.applied}`);
  console.log(`  Failed: ${result.failed || 0}`);
  console.log(`  Duration: ${Date.now() - startTime}ms`);

  if (result.errors && result.errors.length > 0) {
    console.log('\nErrors:');
    for (const err of result.errors) {
      console.log(`  ${err.version}: ${err.error}`);
    }
    process.exit(1);
  }

  if (result.applied > 0) {
    console.log('\nApplied migrations:');
    for (const v of result.migrations) {
      console.log(`  - ${v}`);
    }
  }

  // Verify integrity after deployment
  console.log('\nRunning post-deployment integrity checks...');
  const integrity = verifyIntegrity(db);
  console.log(`Foreign Keys: ${integrity.foreignKeys ? 'OK' : 'FAILED'}`);
  if (!integrity.foreignKeys) {
    console.error('FK Errors:', integrity.fkErrors);
    process.exit(1);
  }

  console.log('\nDeployment completed successfully!');
  console.log(`Total time: ${Date.now() - startTime}ms`);
}

main().catch(console.error);