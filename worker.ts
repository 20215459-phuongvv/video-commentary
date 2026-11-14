// Worker entry: `npm run worker`. Does NOT run migrations (use `npm run db:migrate`).
import { closeDb } from './db/client';
import { warnIfTestMode } from './lib/config';
import { ensureSchema, startWorker } from './lib/jobs/worker';
import './lib/jobs/handlers';

async function main() {
  await ensureSchema();
  const ac = new AbortController();
  const stop = () => {
    console.log('worker: stopping after current job');
    ac.abort();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  warnIfTestMode(process.env.MODE);
  console.log('worker: started');
  await startWorker({ signal: ac.signal });
  await closeDb();
  console.log('worker: stopped');
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
