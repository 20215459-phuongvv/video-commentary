import type { Query } from '@/db/client';

/** Serializes every allowed_emails write so last-admin checks and the writes that follow are race-free. */
export const lockAllowedEmails = (q: Query) => q("SELECT pg_advisory_xact_lock(hashtext('admin:allowed_emails'))");
