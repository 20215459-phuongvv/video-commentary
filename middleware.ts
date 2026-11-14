import { NextResponse, type NextRequest } from 'next/server';

// Edge runtime: no database here. Only checks that a session cookie exists;
// the cookie is verified and the email re-checked by requireUser in API routes.
export function middleware(req: NextRequest) {
  if (process.env.MODE !== 'production') return NextResponse.next();
  if (req.cookies.get('vc_session')?.value) return NextResponse.next();
  return NextResponse.redirect(new URL('/login', req.url));
}

export const config = {
  matcher: ['/((?!login|api|_next/static|_next/image|favicon.ico).*)'],
};
