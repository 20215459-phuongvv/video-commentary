import type { AuthProvider } from './provider';
import { upsertUser } from './provider';

export const TEST_ADMIN_EMAIL = 'test-admin@local';

/** MODE=test: no login, always the fixed admin. */
export const testProvider: AuthProvider = {
  getUser: () => upsertUser(TEST_ADMIN_EMAIL, 'admin', 'Test Admin'),
};
