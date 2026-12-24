import { apiFetch, inProcess } from "@/lib/server/api";

/** The API's public address on a single-app deployment (mobile app, sign-in callbacks, webhooks). The API checks every call itself. */
export const maxDuration = 60;

async function handle(req: Request) {
  if (!inProcess) return new Response("Not found", { status: 404 });
  const url = new URL(req.url);
  const body = req.body ? new Uint8Array(await req.arrayBuffer()) : undefined;
  return apiFetch(url.pathname.replace(/^\/api\/v1/, "") + url.search, { method: req.method, headers: Object.fromEntries(req.headers), body });
}
export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE, handle as HEAD, handle as OPTIONS };
