export const PRISMA = Symbol("PRISMA");
export const CONFIG = Symbol("CONFIG");
export interface ApiConfig {
  /** Signs access tokens. At least 32 random characters; keep it out of git. */
  jwtSecret: string;
  trackingBaseUrl: string;
  /** Where invite links point. */
  webBaseUrl: string;
  /** Public address of this API, used to show hook URLs. */
  apiBaseUrl?: string;
  /** 32 bytes, base64. Encrypts connection credentials. */
  encryptionKey: string;
  /** Where outside providers send people back after they approve. Absent providers answer "not set up yet". */
  oauth?: OAuthConfig;
  /** Free-only mode: accounts whose provider can charge money (WhatsApp Cloud) cannot be connected. Set FREE_ONLY=false to allow them. */
  freeOnly?: boolean;
}
export interface OAuthConfig {
  redirectUri: string;
  meta?: { appId: string };
  google?: { clientId: string };
  /** Dev only: the "provider" approves at once, so the whole flow can be run with no developer app. */
  fake?: boolean;
}
export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_DAYS = 30;
export const INVITE_TTL_DAYS = 7;
