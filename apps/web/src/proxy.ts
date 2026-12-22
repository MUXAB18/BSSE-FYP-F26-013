import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic check: no session cookie, no workspace. This only looks at cookies (the docs say not to fetch
 * here); the API checks the real token on every call. A missing access cookie with a refresh cookie goes
 * through /api/auth/refresh first.
 */
export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const has = (k: string) => !!req.cookies.get(k)?.value;
  const signedIn = has("exora_access") || has("exora_demo");
  if (pathname === "/login") return signedIn ? NextResponse.redirect(new URL("/dashboard", req.url)) : NextResponse.next();
  if (signedIn) return NextResponse.next();
  const next = encodeURIComponent(pathname + search);
  if (has("exora_refresh")) return NextResponse.redirect(new URL(`/api/auth/refresh?next=${next}`, req.url));
  return NextResponse.redirect(new URL(`/login?next=${next}`, req.url));
}

export const config = { matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|webp|ico|txt|xml)$).*)"] };
