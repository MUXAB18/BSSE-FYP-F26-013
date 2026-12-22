import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

/**
 * Clerk signs people in. This is the optimistic gate: no Clerk session and no demo workspace, no pages (it only reads the
 * session; the API checks the real token on every call). API routes answer for themselves, so they are left alone here, but
 * stay in the matcher so `auth()` works inside them.
 */
export default clerkMiddleware(async (auth, req) => {
  const { pathname, search } = req.nextUrl;
  if (pathname.startsWith("/api") || pathname.startsWith("/trpc")) return NextResponse.next();
  const demo = !!req.cookies.get("exora_demo")?.value;
  const { userId } = await auth();
  const signedIn = !!userId || demo;
  // Clerk's own pages (sign-in, sign-up, and the steps they redirect through) are always reachable.
  if (pathname.startsWith("/sign-in") || pathname.startsWith("/sign-up")) return NextResponse.next();
  if (pathname === "/login") return signedIn ? NextResponse.redirect(new URL("/dashboard", req.url)) : NextResponse.next();
  if (signedIn) return NextResponse.next();
  return NextResponse.redirect(new URL(`/login?next=${encodeURIComponent(pathname + search)}`, req.url));
});

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|webp|ico|txt|xml)$).*)",
    "/(api|trpc)(.*)",
  ],
};
