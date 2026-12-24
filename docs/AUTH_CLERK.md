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

## The automation console is a separate sign-in

> Superseded by the next section (ADR-035): the console now signs in with Clerk. What follows is kept as the record of the first design.

`/automation` does not use Clerk. It signs in with an email and password through the API's password routes (see ADR-033), with its own cookies `exora_auto_access`, `exora_auto_refresh` and `exora_auto_keep`. So `AUTH_LEGACY` is no longer only a development leftover: in production set `AUTH_LEGACY=1` if the console is used, and `AUTOMATION_SIGNUP=1` only if accounts may be created from its sign-in screen. Clerk users and automation accounts are different `users` rows (different emails); the API accepts both kinds of token. Deleting the password routes would remove the console's sign-in.

## The automation console signs in with Clerk, and only the administrator can use it

`/automation` uses the same Clerk as the rest of the app (`<SignIn routing="hash">` inside its own card, no sign-up link) and calls the API through `/api/exora`. Anyone can sign in with Clerk, but only the administrator gets past it: everyone else, company owners included, is told automation is for the administrator only, and the API refuses their calls (ADR-035).

- **Administrators:** `AUTOMATION_ADMINS` in the API's `.env`, comma separated emails. Development defaults to `admin@exora.com`. Production has no default: set it, or nobody can edit (blank means nobody there; blank in development uses the default). Only code that builds the API without the option, such as the tests, gets no extra rule.
- **Automation-only accounts:** `AUTOMATION_ONLY_ACCOUNTS` (comma separated emails, blank by default) names administrators who should only use the console: `GET /v1/auth/me` answers `automationOnly: true` and the web app sends them to `/automation`. It changes what is shown, not what the API allows, and deletes nothing.
- **Create the administrator in Clerk yourself** (the repo never holds the password): Clerk dashboard, your application, Users, Create user, with the email on the list and a password you choose. Creating it in the dashboard avoids the email verification code, which matters when the address is not a real inbox. Then run `npm run db:deploy` and `npm run db:seed:automation` once so that email owns Exora's own workspace (a company with the slug `exora`, created as "Exora" the first time, or the slug in `AUTOMATION_ORG`; never a customer's company). The console shows "Exora" and "Administrator", not a company name or a company role, and start the API with `CLERK_SECRET_KEY` set (the API needs it to check the token; without it the console says the server did not accept the sign-in).
- **Email and password only:** the sign-in card at `/automation` offers the administrator's email and password and nothing else. The Google and other social buttons, the "or" line and the other-method links are hidden there (the Exora app's own sign-in is unchanged). That is the card, not the lock: the lock is the API, which accepts only a Clerk session whose verified email is on the list, so any other email or provider gets the "administrator only" card and no data. Keep the administrator's Clerk user password-only (do not link Google to it).
- **It cannot be given away:** the list is read from the server's environment and nothing in the API or the screens can add to it. No company role, invite or team setting carries automation, owners and managers included, and the Exora app has no link to the console.
- **What the administrator is:** the owner of Exora's own workspace (slug `exora`), so every permission is held there. The administrator is not a member of any customer company and has no access to a customer's data through this account.
- **First sign-in:** the API links the Clerk user to the seeded row by verified email. The administrator with no company yet sees "set up your company".
- **Why only Clerk sessions count:** a password account's email is not verified, so the legacy routes can never make someone an administrator.
- **Production:** turn off public sign-up in Clerk (Restrictions) or invite only; the limit holds either way, but you do not want strangers in the app. Claim the Clerk application first if it is still a keyless development one (`npx clerk@latest auth login`).
