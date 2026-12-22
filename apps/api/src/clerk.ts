import { createClerkClient, verifyToken } from "@clerk/backend";

/** What the API needs from Clerk: prove a session token, and read the person's profile once, the first time they appear. */
export interface ClerkVerifier {
  /** The Clerk user id and session id of a valid session token, or null. Never throws. */
  verify(token: string): Promise<{ clerkUserId: string; sessionId: string } | null>;
  /** A verified email and a display name, for creating the local user. */
  profile(clerkUserId: string): Promise<{ name: string; email: string | null }>;
}

/** Checks tokens with CLERK_SECRET_KEY (or networkless with CLERK_JWT_KEY, the instance's public key). */
export function createClerkVerifier(o: { secretKey: string; jwtKey?: string; authorizedParties?: string[] }): ClerkVerifier {
  const client = createClerkClient({ secretKey: o.secretKey });
  return {
    async verify(token) {
      try {
        const c = await verifyToken(token, { secretKey: o.secretKey, ...(o.jwtKey ? { jwtKey: o.jwtKey } : {}), ...(o.authorizedParties?.length ? { authorizedParties: o.authorizedParties } : {}) });
        return typeof c.sub === "string" && typeof c.sid === "string" ? { clerkUserId: c.sub, sessionId: c.sid } : null;
      } catch { return null; }
    },
    async profile(id) {
      const u = await client.users.getUser(id);
      const primary = u.emailAddresses.find((e) => e.id === u.primaryEmailAddressId) ?? u.emailAddresses[0];
      // Only a verified address may be linked to an existing account, so nobody can claim someone else's by typing it.
      const email = primary?.verification?.status === "verified" ? primary.emailAddress.toLowerCase() : null;
      const name = [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.username || email?.split("@")[0] || "New user";
      return { name, email };
    },
  };
}
