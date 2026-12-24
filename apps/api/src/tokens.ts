export const PRISMA = Symbol("PRISMA");
export const CONFIG = Symbol("CONFIG");
/** The node types this installation can validate and run: { defs, impls } from @exora/workflow (loadRegistries). */
export const FLOW = Symbol("FLOW");
export interface ApiConfig {
  /** Clerk is the sign-in provider when this is set. Memberships and roles stay in our database. */
  clerk?: import("./clerk").ClerkVerifier;
  /**
   * Email addresses of the administrators: the only people who may use automation at all: see it, create it, change it, run it (see ADMIN_ONLY_PERMISSIONS in @exora/shared).
   * Absent: no extra rule, the roles decide. Present, even if empty: nobody else may, whatever their role, so an empty list means nobody can.
   * Only a Clerk sign-in counts (its email is verified); a password account never does.
   */
  automationAdmins?: string[];
  /** Emails of accounts meant for the automation console only: the web app sends them there instead of showing its own screens. It only decides what is shown, not what the API allows. */
  automationOnly?: string[];
  /** Password sign-in, sign-up and refresh with our own tokens. On by default outside production; the Clerk cutover turns it off. */
  legacyAuth?: boolean;
  /** Signs access tokens. At least 32 random characters; keep it out of git. */
  jwtSecret: string;
  trackingBaseUrl: string;
  /** Where invite links point. */
  webBaseUrl: string;
  /** A direct (not pooled) database address the live email screens listen on. Absent: no live push, the screens keep asking every few seconds. */
  liveDatabaseUrl?: string;
  /** Public address of this API, used to show hook URLs. */
  apiBaseUrl?: string;
  /** 32 bytes, base64. Encrypts connection credentials. */
  encryptionKey: string;
  /** Where outside providers send people back after they approve. Absent providers answer "not set up yet". */
  oauth?: OAuthConfig;
  /** Limit on requests per caller per window, on every route. Absent: not limited (tests); main.ts turns it on. */
  rateLimit?: import("./hardening").RateLimitConfig;
  /** Behind the web proxy the caller's address arrives in X-Forwarded-For; trust it only when that is true, or anyone could claim any address. */
  trustProxy?: boolean;
  /** Free-only mode: accounts whose provider can charge money (WhatsApp Cloud) cannot be connected. Set FREE_ONLY=false to allow them. */
  freeOnly?: boolean;
  /** Node types of this installation. Defaults to the built-ins; main.ts adds FLOW_NODE_MODULES so the API validates what the workers run. */
  flow?: { defs: import("@exora/workflow").DefinitionRegistry; impls: import("@exora/workflow").ImplementationRegistry };
}
export interface OAuthConfig {
  redirectUri: string;
  meta?: { appId: string };
  google?: { clientId: string; /** Overrides `redirectUri` for Google. The worker must use the same one. */ redirectUri?: string };
  /** Microsoft Entra app for Outlook. The secret lives only in the worker. */
  microsoft?: { clientId: string; /** common, organizations, consumers or a directory id. Default common. */ tenant?: string; redirectUri?: string };
  /** Dev only: the "provider" approves at once, so the whole flow can be run with no developer app. */
  fake?: boolean;
}
export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_DAYS = 30;
export const INVITE_TTL_DAYS = 7;
