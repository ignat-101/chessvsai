import { table, integer, text } from 'sdk/db';

// Your database tables go here as named exports. Deploying this file registers the
// schema; applying the changes (a migration) updates the database.

export const appStorage = table('app_storage', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  expiresAt: integer('expires_at'),
});
