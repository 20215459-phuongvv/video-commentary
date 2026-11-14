import { errorResponse } from '@/lib/http';
import { getConfig } from '@/lib/config';
import { handleCallback } from '@/lib/auth/google-provider';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    if (getConfig().mode !== 'production') return new Response('Not found', { status: 404 });
    return await handleCallback(req);
  } catch (e) {
    return errorResponse(e);
  }
}
