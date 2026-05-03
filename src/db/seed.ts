import { config } from 'dotenv';
config({ path: '.env.local' });

import { existsSync, readFileSync } from 'fs';
import postgres from 'postgres';

const client = postgres(process.env.DATABASE_URL!);
const snapshotPath = new URL('./snapshot.sql', import.meta.url);

const appTables = [
  'comments',
  'issue_history',
  'issue_labels',
  'roadmap_projects',
  'cron_tasks',
  'issues',
  'schedules',
  'team_members',
  'views',
  'labels',
  'issue_statuses',
  'projects',
  'roadmaps',
  'teams',
  'users',
  'app_settings',
];

function prepareSnapshotSql(sql: string) {
  return sql
    .split('\n')
    .filter(line => !line.startsWith('\\'))
    .filter(line => !line.includes('drizzle.__drizzle_migrations'))
    .join('\n');
}

async function restoreSnapshot() {
  if (!existsSync(snapshotPath)) {
    throw new Error('src/db/snapshot.sql is required for db:seed');
  }

  console.log('Restoring database from src/db/snapshot.sql...');

  await client.unsafe(`
    TRUNCATE ${appTables.map(table => `public.${table}`).join(', ')}
    RESTART IDENTITY CASCADE
  `);

  const snapshotSql = prepareSnapshotSql(readFileSync(snapshotPath, 'utf8'));
  await client.unsafe(snapshotSql);

  console.log('Snapshot restore complete.');
}

restoreSnapshot()
  .then(() => client.end())
  .catch(async err => {
    console.error('Seed failed:', err);
    await client.end({ timeout: 5 }).catch(() => {});
    process.exit(1);
  });
