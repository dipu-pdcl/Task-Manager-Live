-- Migration: Add sample_migration
-- Created: 2024-01-15T10:30:00.000Z

-- Add sample_column to projects table
ALTER TABLE projects ADD COLUMN sample_column TEXT;

-- ROLLBACK
ALTER TABLE projects DROP COLUMN sample_column;
-- END ROLLBACK