import { spawn } from 'child_process';
import { config } from 'dotenv';
import postgres from 'postgres';

config({ path: '.env.local' });

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/linearclone';
const WEB_SERVER_URL = process.env.WEB_SERVER_URL ?? 'http://localhost:3000';

const children = new Set();

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    console.log(`$ ${[command, ...args].join(' ')}`);
    const child = spawn(command, args, {
      stdio: 'inherit',
      shell: process.platform === 'win32',
      ...options,
    });

    child.on('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(' ')} exited with code ${code}`));
    });
    child.on('error', reject);
  });
}

function start(command, args, name) {
  console.log(`$ ${[command, ...args].join(' ')}`);
  const child = spawn(command, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

  children.add(child);
  child.on('exit', code => {
    children.delete(child);
    if (!shuttingDown) {
      console.error(`[${name}] exited with code ${code}`);
      shutdown(code ?? 1);
    }
  });

  return child;
}

let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  for (const child of children) {
    child.kill('SIGTERM');
  }

  setTimeout(() => process.exit(code), 250);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

async function dockerComposeUp() {
  try {
    await run('docker', ['compose', 'up', '-d']);
  } catch {
    await run('docker-compose', ['up', '-d']);
  }
}

async function waitForDatabase() {
  const deadline = Date.now() + 60_000;
  let lastError;

  while (Date.now() < deadline) {
    const sql = postgres(DATABASE_URL, { max: 1 });
    try {
      await sql`select 1`;
      await sql.end();
      return;
    } catch (err) {
      lastError = err;
      await sql.end({ timeout: 1 }).catch(() => {});
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }

  throw lastError ?? new Error('database did not become ready');
}

async function hasSeedData() {
  const sql = postgres(DATABASE_URL, { max: 1 });
  try {
    const [row] = await sql`select exists(select 1 from public.users limit 1) as exists`;
    return Boolean(row?.exists);
  } finally {
    await sql.end();
  }
}

async function waitForWebServer() {
  const deadline = Date.now() + 120_000;
  let lastError;

  while (Date.now() < deadline) {
    try {
      const res = await fetch(WEB_SERVER_URL);
      if (res.status < 500) return;
    } catch (err) {
      lastError = err;
    }

    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  throw lastError ?? new Error('web server did not become ready');
}

async function main() {
  await dockerComposeUp();
  await waitForDatabase();
  await run('npm', ['run', 'db:migrate']);

  if (await hasSeedData()) {
    console.log('Database already has seed data; skipping db:seed.');
  } else {
    await run('npm', ['run', 'db:seed']);
  }

  start('npm', ['run', 'dev'], 'web');
  await waitForWebServer();
  start('npm', ['run', 'conductor'], 'conductor');

  console.log(`Web server: ${WEB_SERVER_URL}`);
  console.log('Press Ctrl+C to stop web and conductor.');
}

main().catch(err => {
  console.error(err);
  shutdown(1);
});
