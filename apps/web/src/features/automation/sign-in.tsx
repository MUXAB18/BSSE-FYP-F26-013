"use client";

import { SignIn } from "@clerk/nextjs";
import { BadgeCheck, GitBranch, Send, Zap, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const STEPS: { Icon: LucideIcon; kind: string; title: string; note: string }[] = [
  { Icon: Zap, kind: "Trigger", title: "Order confirmed", note: "Starts when a buyer's order is confirmed" },
  { Icon: GitBranch, kind: "Condition", title: "Deposit paid?", note: "Checks the payment milestone" },
  { Icon: BadgeCheck, kind: "Approval", title: "Manager approves", note: "A person says yes before anything goes out" },
  { Icon: Send, kind: "Action", title: "Send customer update", note: "Email or WhatsApp, with the order details" },
];

/**
 * The automation console's sign-in, at /automation. Clerk signs people in, as in the Exora app, but there is no sign-up here: automations are
 * used only by the administrator, whose account is made in Clerk. It offers the email and password only (no Google or other social sign-in). Anyone else who signs in is told it is not for them.
 */
export function AutomationSignIn() {
  const path = usePathname();
  return (
    <main className="relative min-h-dvh overflow-hidden px-5 py-8 sm:px-10">
      <p className="flex items-center gap-2.5 text-[14px] font-semibold"><span className="relative grid h-9 w-9 place-items-center rounded-[12px] bg-primary text-[16px] font-extrabold text-on-primary shadow-float">E<span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-accent" /></span>Exora <span className="font-medium text-muted">Automation</span></p>
      <div className="mx-auto mt-6 grid max-w-[1040px] items-center gap-10 lg:mt-[7dvh] lg:grid-cols-[400px_minmax(0,1fr)] lg:gap-14">
        <div className="glass-strong rounded-card w-full max-w-[420px] p-7 max-lg:mx-auto">
          <h1 className="text-[28px] leading-tight font-semibold tracking-tight">Sign in to Automation</h1>
          <p className="mt-1 mb-5 text-[14px] text-muted">Workflows, runs and the queue. Sign in with the administrator email and password. Nobody else, and no other sign-in method, can open this.</p>
          {/* Clerk's own heading and sign-up link are hidden: this card has its own heading, and nobody signs up here. Google and the other social buttons, the "or" line and the other-method links are hidden too: the administrator signs in with the email and password only. The API is the real gate (it accepts only the verified administrator email), this just stops offering anything else. */}
          <SignIn routing="hash" fallbackRedirectUrl={path || "/automation"} appearance={{ elements: { header: { display: "none" }, footerAction: { display: "none" }, socialButtonsRoot: { display: "none" }, dividerRow: { display: "none" }, alternativeMethodsBlockButton: { display: "none" } } }} />
          <p className="mt-5 border-t border-line pt-4 text-center text-[13px] text-muted">Looking for the Exora app? <Link href="/login" className="font-semibold text-fg hover:underline">Sign in there</Link></p>
        </div>

        <div aria-hidden className="relative hidden max-w-[520px] lg:block">
          <div className="rounded-card bg-surface p-6">
            <div className="flex items-center justify-between"><span className="text-[13px] font-semibold">How a workflow reads</span><span className="rounded-full bg-sunken px-2.5 py-1 text-[11px] font-semibold text-muted">Example</span></div>
            <ol className="mt-5">
              {STEPS.map(({ Icon, kind, title, note }, i) => (
                <li key={title} className="relative flex gap-4 pb-6 last:pb-0">
                  {i < STEPS.length - 1 && <span className="absolute top-11 bottom-1 left-[19px] w-px bg-fg/15" />}
                  <span className="relative grid h-10 w-10 shrink-0 place-items-center rounded-full bg-sunken"><Icon size={17} strokeWidth={1.6} /></span>
                  <span className="min-w-0 pt-0.5"><span className="flex items-center gap-2"><span className="font-semibold">{title}</span><span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-semibold text-muted">{kind}</span></span><span className="block text-[13px] text-muted">{note}</span></span>
                </li>
              ))}
            </ol>
          </div>
          <ul className="mt-4 grid grid-cols-3 gap-3 text-[13px]">
            {["Every run is logged, step by step", "Nothing is sent before a person approves", "Only the administrator can use automation"].map((t) => <li key={t} className="rounded-card bg-surface p-4 leading-snug text-muted">{t}</li>)}
          </ul>
        </div>
      </div>
      <p className="mt-8 text-center text-[11px] text-muted lg:absolute lg:bottom-5 lg:left-10 lg:mt-0 lg:text-left">© 2027 Exora · Final year project demo</p>
    </main>
  );
}
