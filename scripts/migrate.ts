import 'dotenv/config';
import { migrate } from '../db/migrate';
import { closeDb } from '../db/client';

migrate()
  .then(() => console.log('Migrations applied'))
  .then(closeDb)
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
