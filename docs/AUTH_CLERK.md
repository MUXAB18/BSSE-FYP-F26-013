# Sign-in with Clerk

Clerk proves who a person is. Exora still decides what they may do: organisations, memberships, roles and invites stay in our database, and the API checks them on every request (ADR-018 for the old scheme, kept for development).

## How a request flows

1. The browser signs in with Clerk (`/login` embeds Clerk's `<SignIn />`; `/sign-up` is Clerk's page).
2. The web app calls the API only through `/api/exora/*`. That server route asks Clerk for the person's session token and forwards it as `Authorization: Bearer`. The browser never holds an API token.
3. The API (`apps/api/src/clerk.ts`, `auth.guard.ts`) verifies the token with Clerk. The first time a Clerk user appears, a local `users` row is created, or an existing account with the same **verified** email is linked (`users.clerk_user_id`). An unverified email is never used to link.
4. A person with no company calls `POST /v1/auth/onboard { orgName }` to create theirs and become its owner. Invites work as before: sign in with Clerk using the invited email, then accept.
5. `X-Org-Id` and the membership and permission checks are unchanged.

`POST /auth/logout` is a no-op for Clerk sessions (Clerk ends its own session in the browser). `GET /auth/sessions` lists only legacy sessions.

## Environment

| Where | Variable | Notes |
|---|---|---|
| web | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | In `apps/web/.env.local` (gitignored). `npx clerk@latest init` writes temporary development keys; claim the app with `npx clerk@latest auth login`. |
| web | `NEXT_PUBLIC_CLERK_SIGN_IN_URL=/login`, `NEXT_PUBLIC_CLERK_SIGN_UP_URL=/sign-up` | Where Clerk sends people. |
| api | `CLERK_SECRET_KEY` | Turns Clerk sign-in on. |
| api | `CLERK_JWT_KEY` | Optional. The instance public key, so tokens are checked without a network call. |
| api | `CLERK_AUTHORIZED_PARTIES` | Optional, comma separated web origins allowed to mint tokens (for example `https://app.example.com`). |
| api | `AUTH_LEGACY` | Our own password sign-in. On by default in development, off in production unless `AUTH_LEGACY=1`. `AUTH_LEGACY=0` turns it off now: `signup`, `login` and `refresh` then answer 404. |

## Cutover state

- Clerk is on when `CLERK_SECRET_KEY` is set on the API. The old password routes and tokens still exist behind `AUTH_LEGACY` so development and the existing tests keep working. Delete them in a later change once every environment runs on Clerk.
- The demo workspace (`exora_demo` cookie, "Open demo workspace") needs no account and does not call the API. It is unchanged.
- Existing password users are not imported into Clerk. They sign in with Clerk using the same verified email and are linked to their old account; their password hashes are not used.
- Still to do: a first-sign-in screen that calls `/auth/onboard`, Clerk webhooks to keep name and email in sync, Clerk Organizations (not used; our memberships stay the source of truth), and moving the sign-in screens' branding into the Clerk dashboard.

## Testing

`apps/api/test/clerk-auth.test.ts` runs the API with a fake verifier (`ClerkVerifier`) and `legacyAuth: false`.
