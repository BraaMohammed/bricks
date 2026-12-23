import { NextRequest, NextResponse } from 'next/server';

import { isAllowedOrigin } from './lib/originAllowlist';

export const config = { matcher: '/api/:path*', runtime: 'nodejs' };

/**
 * Refuses any caller whose Origin is not allowed, before a route runs. CORS
 * headers alone would not: a "simple" cross-origin POST still executes.
 */
export function middleware(request: NextRequest) {
  const origin = request.headers.get('origin');
  if (origin && isAllowedOrigin(origin)) return NextResponse.next();

  console.warn(
    `🚫 Refused ${request.method} ${request.nextUrl.pathname} from origin ${JSON.stringify(origin?.slice(0, 200) ?? null)}`,
  );
  const error = origin
    ? `Origin ${origin} is not allowed. To trust it, set BRICKS_ALLOWED_ORIGINS=${origin} in api/bricks-api/.env.local and restart the API. A trusted origin can run code on this computer.`
    : 'Requests without an Origin header are not allowed. Scripts must send one, for example Origin: http://localhost:8080.';

  // The refused origin may read this message, so the UI can show what to do.
  return NextResponse.json(
    { success: false, error },
    {
      status: 403,
      headers: origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {},
    },
  );
}
