import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { query, closeDb } from './client';

export const FIRST_ADMIN_EMAIL = 'deadlinerunnerr@gmail.com';

/** Insert the first admin into allowed_emails. Idempotent. */
export async function seedAdmin(): Promise<void> {
  await query(
    `INSERT INTO allowed_emails (email, role, added_by) VALUES ($1, 'admin', 'seed')
     ON CONFLICT (email) DO NOTHING`,
    [FIRST_ADMIN_EMAIL],
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  seedAdmin()
    .then(() => console.log(`Seeded admin ${FIRST_ADMIN_EMAIL}`))
    .then(closeDb)
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
