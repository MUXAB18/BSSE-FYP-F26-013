"use client";

import { useUser } from "@clerk/nextjs";
import { Building2, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui";
import { api, ApiError } from "@/lib/automation/api";
import { useSession } from "@/lib/automation/session";
import type { Me } from "@/lib/automation/types";

/** Signed in with Clerk, but the console has nothing to open: no company yet, or the API did not accept the sign-in. */
export function Blocked({ reason, me }: { reason: "no-company" | "unverified"; me?: Me }) {
  const { retry, signOut } = useSession();
  const { user } = useUser();
  const email = user?.primaryEmailAddress?.emailAddress ?? me?.user.email ?? "this account";
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (reason === "unverified") {
    return (
      <div role="alert" className="rounded-card bg-surface p-8 text-center">
        <ShieldAlert size={26} aria-hidden className="mx-auto text-muted" />
        <h2 className="mt-3 text-lg font-semibold">The Exora server did not accept this sign-in</h2>
        <p className="mt-1 text-[14px] text-muted">You are signed in as {email}, but the API could not check it with Clerk. The API needs <code className="rounded bg-sunken px-1.5 py-0.5 text-[13px]">CLERK_SECRET_KEY</code> in the root <code className="rounded bg-sunken px-1.5 py-0.5 text-[13px]">.env</code> (see docs/AUTH_CLERK.md), then restart it.</p>
        <div className="mt-5 flex flex-wrap justify-center gap-2"><Button variant="primary" onClick={retry}>Try again</Button><Button onClick={() => void signOut()}>Sign out</Button></div>
      </div>
    );
  }
  // Someone who may change automations (an administrator) can start a company here. Anyone else has to be invited to one.
  const mayCreate = !!me?.canEditAutomations;
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) { setError("Enter a company name (at least 2 letters)."); return; }
    setBusy(true); setError(null);
    try { await api.post("/auth/onboard", { orgName: name.trim() }); retry(); } catch (x) { setError(x instanceof ApiError ? x.message : "Could not create the company."); setBusy(false); }
  };
  return (
    <div className="rounded-card bg-surface p-8">
      <Building2 size={26} aria-hidden className="mx-auto text-muted" />
      {mayCreate ? (
        <form onSubmit={(e) => void create(e)} className="mt-3 space-y-3 text-center">
          <h2 className="text-lg font-semibold">Set up your company</h2>
          <p className="text-[14px] text-muted">{email} is not in a company yet. Name one to start; you will be its owner.</p>
          <input aria-label="Company name" value={name} onChange={(e) => { setName(e.target.value); setError(null); }} placeholder="Company name" autoFocus className="field w-full text-center" />
          {error && <p role="alert" className="text-[13px] text-danger-ink">{error}</p>}
          <div className="flex flex-wrap justify-center gap-2"><Button variant="primary" type="submit" disabled={busy}>{busy ? "Creating" : "Create company"}</Button><Button type="button" onClick={() => void signOut()}>Sign out</Button></div>
        </form>
      ) : (
        <div className="mt-3 text-center">
          <h2 className="text-lg font-semibold">You are not part of a company yet</h2>
          <p className="mt-1 text-[14px] text-muted">{email} can look at automations once a company owner invites this email. Only an administrator can create or change them.</p>
          <div className="mt-5 flex flex-wrap justify-center gap-2"><Button onClick={retry}>Check again</Button><Button onClick={() => void signOut()}>Sign out</Button></div>
        </div>
      )}
    </div>
  );
}
