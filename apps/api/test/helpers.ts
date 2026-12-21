import { createClient, type PrismaClient } from "@exora/db";
import { resetDb, TEST_DATABASE_URL } from "@exora/db/testing";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { createApp } from "../src/app";

export const config = { jwtSecret: "test-secret-test-secret-test-secret-123", trackingBaseUrl: "https://exora.test/track", webBaseUrl: "https://web.test", apiBaseUrl: "https://api.test", encryptionKey: Buffer.alloc(32, 7).toString("base64"), oauth: { redirectUri: "https://api.test/v1/connections/oauth/callback", fake: true } };
export const PASSWORD = "correct horse battery";

export interface Rig { prisma: PrismaClient; app: NestFastifyApplication; }
export async function startRig(): Promise<Rig> { const prisma = createClient(TEST_DATABASE_URL); return { prisma, app: await createApp(prisma, config) }; }
export async function stopRig(r: Rig) { await r.app.close(); await r.prisma.$disconnect(); }
export const reset = (r: Rig) => resetDb(r.prisma);

export interface Who { token: string; refresh: string; userId: string; orgId: string; email: string; }
export function api(r: Rig) {
  const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, o: { token?: string; org?: string; body?: object } = {}) =>
    r.app.inject({ method, url, payload: o.body, headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.org ? { "x-org-id": o.org } : {}) } });
  /** Signs a new owner up with their own organisation. */
  const signup = async (name: string, email = `${name.toLowerCase().replace(/\W/g, "")}@example.test`, orgName = `${name} Sports`): Promise<Who> => {
    const res = await call("POST", "/v1/auth/signup", { body: { name, email, password: PASSWORD, orgName } });
    if (res.statusCode !== 201) throw new Error(`signup failed: ${res.body}`);
    const b = res.json();
    return { token: b.tokens.accessToken, refresh: b.tokens.refreshToken, userId: b.user.id, orgId: b.organisation.id, email };
  };
  /** Invites someone into `owner`'s organisation and accepts it as a brand-new user. */
  const addMember = async (owner: Who, role: string, name: string): Promise<Who> => {
    const email = `${name.toLowerCase()}@example.test`;
    const inv = await call("POST", "/v1/team/invites", { token: owner.token, org: owner.orgId, body: { email, role } });
    if (inv.statusCode !== 201) throw new Error(`invite failed: ${inv.body}`);
    const acc = await call("POST", "/v1/auth/invites/accept", { body: { token: inv.json().token, name, password: PASSWORD } });
    if (acc.statusCode !== 200) throw new Error(`accept failed: ${acc.body}`);
    const t = acc.json().tokens, me = await call("GET", "/v1/auth/me", { token: t.accessToken });
    return { token: t.accessToken, refresh: t.refreshToken, userId: me.json().user.id, orgId: owner.orgId, email };
  };
  return { call, signup, addMember };
}
