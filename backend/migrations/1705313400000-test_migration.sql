-- Migration: Add test_column to projects table
-- Created: 2024-10-19T08:30:00.000Z

-- Add a new column to projects table
ALTER TABLE projects ADD COLUMN test_column TEXT DEFAULT 'test';

-- ROLLBACK
ALTER TABLE projects DROP COLUMN test_column;
-- END ROLLBACK