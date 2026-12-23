"use client";

import { SMTP_PORTS, defaultSmtpSecurity, type EmailAccountDto, type EmailMessageDetailDto, type EmailSetupDto, type OauthStartDto } from "@exora/shared";
import { Check, ChevronDown, LoaderCircle, Mail, Send, ShieldCheck, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button, Field, Modal, Panel, Pill } from "@/components/ui";
import { api, ApiError } from "@/lib/automation/api";
import { providerName, statusInfo, timeAgo } from "@/lib/email/plain";
import { useEmailSession } from "@/lib/email/session";
import { nowMs, problemText, useInterval, useList } from "@/lib/email/use";
import { useLiveReload, useLiveStatus } from "@/lib/email/live";
import { watchMessage } from "@/lib/email/watch";
import { EmailGate, IssueNote, ProviderLogo, Problem, Success } from "./bits";

const KEY = "exora-email-signin";
const finished = new Set<string>();      // a sign-in is finished once, even if the screen is shown twice
const OAUTH = [
  { provider: "gmail", title: "Gmail", blurb: "Use your Gmail or Google Workspace address.", Google: true },
  { provider: "outlook", title: "Outlook", blurb: "Use your Outlook, Hotmail or Microsoft 365 address.", Google: false },
] as const;

/** What the provider's "no" looks like to a person. */
const DIFFERENT_WINDOW = "This sign-in was started in a different window, so it can't be finished here. Please start again.";
const readSignin = (): { pendingId?: string; nonce?: string } | null => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? "null"); } catch { return null; } };
const returnError = (m: string) => /denied|cancel|declin|not allow/i.test(m) ? "You didn't allow Exora to send email, so nothing was connected. Try again and choose Allow." : m;

const STEPS = ["Choose your email", "Sign in", "Allow permission", "Connected"] as const;
function Steps({ at }: { at: 0 | 1 | 2 | 3 | 4 }) {
  return (
    <ol aria-label="Steps to connect your email" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {STEPS.map((s, i) => {
        const done = i < at, now = i === at;
        return (
          <li key={s} aria-current={now ? "step" : undefined} className={`flex items-center gap-3 rounded-[18px] px-3.5 py-3 text-[13px] font-semibold ${done ? "bg-ok-soft text-ok-ink" : now ? "bg-primary text-on-primary" : "bg-sunken text-muted"}`}>
            <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[12px] ${done ? "bg-ok text-white" : now ? "bg-on-primary/15" : "bg-surface"}`}>{done ? <Check size={14} aria-hidden /> : i + 1}</span>
            <span className="leading-tight">{s}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** Settings → Email. Connect with Google or Microsoft in a few clicks; no keys, hosts or ports. */
export function EmailConnect() {
  return <EmailGate><Connect /></EmailGate>;
}

type Back = { phase: "idle" } | { phase: "finishing"; provider: string } | { phase: "done"; text: string } | { phase: "error"; text: string };

function Connect() {
  const { can, refreshStatus } = useEmailSession();
  const router = useRouter(), params = useSearchParams();
  const accounts = useList<EmailAccountDto[]>("/email/accounts");
  const setup = useList<EmailSetupDto>("/email/setup");
  // The provider sends the person back here with ?pending=… (or ?error=…). That decides what the screen starts out saying.
  const pending = params.get("pending"), provider = params.get("provider") ?? "", err = params.get("error");
  const [back, setBack] = useState<Back>(() => {
    if (err) return { phase: "error", text: returnError(err) };
    if (pending) { const st = readSignin(); return st?.nonce && st.pendingId === pending ? { phase: "finishing", provider } : { phase: "error", text: DIFFERENT_WINDOW }; }
    return { phase: "idle" };
  });
  const [starting, setStarting] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [shared, setShared] = useState(false);
  const canShare = can("email.manage"), canAdd = can("email.accounts");
  const list = accounts.data ?? [];
  const working = list.filter((a) => a.status === "connected");
  const connecting = list.some((a) => a.phase === "connecting");

  // While something is being connected, look again every couple of seconds, so "Connected" appears on its own.
  const liveOn = useLiveStatus();
  useLiveReload(accounts.reload, ["account"]);
  useInterval(() => { accounts.reload(); }, liveOn ? 10_000 : 2500, connecting || back.phase === "finishing");
  useEffect(() => { if (!connecting && back.phase === "idle") refreshStatus(); }, [connecting, back.phase, refreshStatus]);

  // Finish the sign-in with the secret only this window holds, then take the code out of the address bar.
  useEffect(() => {
    if (!pending && !err) return;
    const clean = () => router.replace("/settings?tab=email", { scroll: false });
    if (err) { sessionStorage.removeItem(KEY); clean(); return; }
    if (!pending || finished.has(pending)) return;
    finished.add(pending);
    const st = readSignin();
    if (!st?.nonce || st.pendingId !== pending) { clean(); return; }
    api.post("/email/accounts/oauth/finish", { pendingId: pending, nonce: st.nonce })
      .then(() => { sessionStorage.removeItem(KEY); clean(); accounts.reload(); })
      .catch((e) => { setBack({ phase: "error", text: problemText(e, "We couldn't finish connecting your email. Please try again.") }); clean(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, err]);

  // When the account we were finishing stops "connecting", say how it went. (Set a moment later, not inside the effect itself.)
  useEffect(() => {
    if (back.phase !== "finishing" || pending || !accounts.data) return;      // still handing the code over, or nothing to look at yet
    const wanted = accounts.data.filter((a) => a.provider === back.provider);
    if (wanted.some((a) => a.phase === "connecting")) return;
    const newest = [...wanted].sort((x, y) => (y.lastCheckedAt ?? "").localeCompare(x.lastCheckedAt ?? ""))[0];
    const result: Back = newest?.status === "connected" ? { phase: "done", text: `${newest.address ?? newest.label} is connected. You can now send email from Exora.` }
      : { phase: "error", text: newest?.issue?.message ?? "We couldn't finish connecting your email. Please try again." };
    const t = setTimeout(() => setBack(result), 0);
    return () => clearTimeout(t);
  }, [accounts.data, back, pending]);

  async function start(p: string, scope: "personal" | "shared" = shared ? "shared" : "personal") {
    setStarting(p); setStartError(null); setBack({ phase: "idle" });
    try {
      const r = await api.post<OauthStartDto>(`/email/accounts/oauth/${p}/start`, { scope });
      sessionStorage.setItem(KEY, JSON.stringify({ pendingId: r.pendingId, nonce: r.nonce, provider: p }));
      window.location.assign(r.authorizeUrl);               // Google's or Microsoft's own page
    } catch (e) { setStartError(problemText(e)); setStarting(null); }
  }

  const at = back.phase === "finishing" ? 3 : working.length ? 4 : starting ? 1 : 0;
  return (
    <div className="space-y-5">
      <header>
        <h2 className="text-[22px] font-semibold tracking-tight">Connect Your Email</h2>
        <p className="mt-1 max-w-2xl text-[14px] text-muted">Connect your email account to send messages directly from your CRM.</p>
      </header>

      {!working.length && <Steps at={at as 0 | 1 | 2 | 3 | 4} />}
      {back.phase === "finishing" && <p role="status" className="flex items-center gap-2 rounded-[18px] bg-info-soft p-4 text-[14px] text-info-ink"><LoaderCircle size={18} className="animate-spin" aria-hidden />Almost done. We are finishing the connection…</p>}
      {back.phase === "done" && <Success>{back.text}</Success>}
      {back.phase === "error" && <Problem>{back.text}</Problem>}
      {startError && <Problem>{startError}</Problem>}
      {accounts.error && <Problem>{accounts.error}</Problem>}

      {canAdd && (
        <div className="grid gap-4 md:grid-cols-2">
          {OAUTH.map((o) => {
            const ready = setup.data ? setup.data[o.provider] || setup.data.fake : true;
            const busy = starting === o.provider;
            return (
              <section key={o.provider} aria-labelledby={`c-${o.provider}`} className="flex flex-col rounded-card bg-surface p-5">
                <div className="flex items-center gap-4"><ProviderLogo provider={o.provider} /><div><h3 id={`c-${o.provider}`} className="text-[16px] font-semibold">{o.title}</h3><p className="text-[13px] text-muted">{o.blurb}</p></div></div>
                <p className="mt-4 flex items-start gap-2 text-[13px] text-muted"><ShieldCheck size={16} aria-hidden className="mt-px shrink-0 text-ok-ink" />Exora only asks to send email for you. It can&apos;t read your inbox, and you can disconnect at any time.</p>
                <div className="mt-5 flex-1" />
                {ready
                  ? <Button variant="primary" disabled={!!starting} onClick={() => void start(o.provider)} className="min-h-[52px] w-full text-[15px]" aria-label={`Continue with ${o.Google ? "Google" : "Microsoft"}`}>{busy ? <><LoaderCircle size={17} className="animate-spin" aria-hidden />Opening {o.Google ? "Google" : "Microsoft"}…</> : `Continue with ${o.Google ? "Google" : "Microsoft"}`}</Button>
                  : <p className="rounded-[14px] bg-sunken p-3 text-[13px] text-muted">{o.title} sign-in isn&apos;t available yet. {canShare ? "It needs to be set up once in the server settings. The steps are in docs/EMAIL_INTEGRATION.md." : "Please ask your administrator or contact support."}</p>}
              </section>
            );
          })}
        </div>
      )}
      {canAdd && canShare && (
        <label className="flex items-center gap-3 rounded-[18px] bg-sunken p-4 text-[14px]"><input type="checkbox" className="h-5 w-5 accent-[var(--primary)]" checked={shared} onChange={(e) => setShared(e.target.checked)} /><span><b className="font-semibold">Share the next account with everyone in the company.</b> <span className="text-muted">Leave this off to keep it just for you.</span></span></label>
      )}

      {accounts.loading && !accounts.data ? <p className="text-muted" aria-busy>Loading your accounts…</p> : list.length ? (
        <Panel title="Your email accounts" sub="Exora sends from the account you pick when you write an email.">
          <ul className="space-y-3">{list.map((a) => <li key={a.id}><AccountCard a={a} onChanged={accounts.reload} onReconnect={() => void start(a.provider, a.scope)} /></li>)}</ul>
        </Panel>
      ) : null}

      {working.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <Link href="/email" className="inline-flex min-h-[46px] items-center gap-2 rounded-full bg-primary px-5 text-[14px] font-semibold text-on-primary hover:bg-primary-hover"><Send size={16} aria-hidden />Write an email</Link>
        </div>
      )}
      {canShare && <Advanced onAdded={accounts.reload} />}
    </div>
  );
}

function AccountCard({ a, onChanged, onReconnect }: { a: EmailAccountDto; onChanged: () => void; onReconnect: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const stop = useRef({ stopped: false });
  useEffect(() => { const s = stop.current; return () => { s.stopped = true; }; }, []);
  const connected = a.status === "connected", connecting = a.phase === "connecting";
  // A sign-in normally finishes in a few seconds. After a minute, say so plainly and let the person start over.
  const [now, setNow] = useState(nowMs);
  useInterval(() => setNow(nowMs()), 5000, connecting);
  const slow = connecting && now - new Date(a.createdAt).getTime() > 60_000;
  const run = async (what: string, fn: () => Promise<void>) => { setBusy(what); setNote(null); try { await fn(); } catch (e) { setNote({ tone: "bad", text: problemText(e) }); } finally { setBusy(null); } };

  const test = () => run("test", async () => {
    const m = await api.post<EmailMessageDetailDto>(`/email/accounts/${a.id}/test`, {});
    setNote({ tone: "ok", text: "Sending a test email to you…" });
    const last = await watchMessage(m.id, (x) => { if (x.status === "failed") setNote({ tone: "bad", text: x.issue?.message ?? "The test email did not go out." }); }, stop.current);
    if (last?.status === "accepted") setNote({ tone: "ok", text: `Test email sent. ${statusInfo(last).label}. Check your inbox${last.to[0] ? ` (${last.to[0]})` : ""}; it can take a minute.` });
    else if (last?.status === "failed") setNote({ tone: "bad", text: last.issue?.message ?? "The test email did not go out." });
    onChanged();
  });
  const recheck = () => run("check", async () => { await api.post(`/email/accounts/${a.id}/check`, {}); setNote({ tone: "ok", text: "Checking your connection…" }); setTimeout(onChanged, 2500); });
  const makeDefault = () => run("default", async () => { await api.patch(`/email/accounts/${a.id}`, { isDefault: true }); onChanged(); });
  const rename = () => run("name", async () => { await api.patch(`/email/accounts/${a.id}`, { senderName: name!.trim() || null }); setName(null); onChanged(); });
  const remove = () => run("remove", async () => { await api.del(`/email/accounts/${a.id}`); setConfirm(false); onChanged(); });

  return (
    <div className="rounded-[22px] bg-sunken p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <ProviderLogo provider={a.provider} size={40} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold">{a.address ?? a.label}</p>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
            {connecting ? <span className="inline-flex items-center gap-1.5 text-info-ink"><LoaderCircle size={13} className="animate-spin" aria-hidden />Connecting…</span>
              : connected ? <span className="inline-flex items-center gap-1.5 font-semibold text-ok-ink"><span aria-hidden className="h-2.5 w-2.5 rounded-full bg-ok" />Connected</span>
              : <span className="inline-flex items-center gap-1.5 font-semibold text-warn-ink"><span aria-hidden className="h-2.5 w-2.5 rounded-full bg-warn" />Needs attention</span>}
            <span>{providerName(a.provider) === "your mail server" ? "Mail server" : providerName(a.provider)}</span>
            {!connecting && <span>Last checked {timeAgo(a.lastCheckedAt)}</span>}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {a.isDefault && <Pill tone="info">Default</Pill>}
          <Pill tone="muted">{a.scope === "shared" ? "Shared with your company" : a.mine ? "Only you" : "Personal"}</Pill>
        </div>
      </div>

      {a.issue && <div className="mt-4"><IssueNote issue={a.issue} busy={busy !== null} compact onAction={a.issue.action === "reconnect" ? onReconnect : a.issue.action === "retry" ? () => void recheck() : undefined} /></div>}
      {slow && <p role="status" className="mt-3 text-[13px] text-muted">This is taking longer than usual. You can cancel and try again. If it keeps happening, ask your company owner to check that the Exora background service is running.</p>}
      {a.detail && !connecting && <p className="mt-2 text-[12px] text-muted">For administrators: {a.detail}</p>}
      {note && <div className="mt-3">{note.tone === "ok" ? <Success>{note.text}</Success> : <Problem>{note.text}</Problem>}</div>}

      {connecting && a.canManage && (
        <div className="mt-4"><Button disabled={busy !== null} onClick={() => void remove()}>{busy === "remove" ? "Cancelling…" : "Cancel"}</Button></div>
      )}
      {!connecting && a.canManage && (
        <div className="mt-4 flex flex-wrap gap-2">
          {connected && <Button variant="primary" disabled={busy !== null} onClick={() => void test()}>{busy === "test" ? <LoaderCircle size={15} className="animate-spin" aria-hidden /> : <Mail size={15} aria-hidden />}Send test email</Button>}
          {a.phase !== "failed" && <Button disabled={busy !== null} onClick={() => void recheck()}>Check connection</Button>}
          {connected && !a.isDefault && <Button disabled={busy !== null} onClick={() => void makeDefault()}>Make default</Button>}
          <Button disabled={busy !== null} onClick={() => setName(a.senderName ?? "")}>Sender name</Button>
          <Button variant="danger" disabled={busy !== null} onClick={() => setConfirm(true)}><Trash2 size={15} aria-hidden />Disconnect</Button>
        </div>
      )}
      {name !== null && (
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void rename(); }}>
          <div className="min-w-[220px] flex-1"><Field label="The name people see" hint="For example your company name. It appears next to your address in their inbox.">{(p) => <input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="Musab Industries" />}</Field></div>
          <Button variant="primary" type="submit" disabled={busy !== null}>Save</Button><Button onClick={() => setName(null)}>Cancel</Button>
        </form>
      )}
      {confirm && (
        <Modal title={`Disconnect ${a.address ?? a.label}?`} onClose={() => setConfirm(false)}>
          <p className="text-[14px] text-muted">Exora will stop sending from this account{a.provider === "gmail" ? " and ask Google to forget the connection" : ""}. Emails waiting to go out through it will not be sent. Emails already sent stay in your history.</p>
          <div className="mt-5 flex justify-end gap-2"><Button onClick={() => setConfirm(false)}>Keep it connected</Button><Button variant="danger" disabled={busy !== null} onClick={() => void remove()}>{busy === "remove" ? "Disconnecting…" : "Disconnect"}</Button></div>
        </Modal>
      )}
    </div>
  );
}

/** Administrators only. A mail server is for companies that do not use Google or Microsoft; it needs technical details, so ordinary users never see it. */
function Advanced({ onAdded }: { onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ label: "", host: "", port: 587, security: "starttls" as "ssl" | "starttls", user: "", pass: "", from: "", senderName: "", scope: "shared" as "shared" | "personal" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const submit = async () => {
    setBusy(true); setErr(null); setDone(false);
    try {
      await api.post("/email/accounts/smtp", { ...f, label: f.label.trim() || f.from, senderName: f.senderName.trim() || undefined });
      setDone(true); setF((x) => ({ ...x, pass: "" })); onAdded();
    } catch (e) { setErr(e instanceof ApiError && e.problems.length ? `${e.message} ${e.problems.join(" ")}` : problemText(e)); } finally { setBusy(false); }
  };
  return (
    <section className="rounded-card bg-surface">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left">
        <span><span className="block text-[15px] font-semibold">Advanced: connect a mail server</span><span className="block text-[13px] text-muted">For administrators only. Most people should use Google or Microsoft above.</span></span>
        <ChevronDown size={18} aria-hidden className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <form className="grid gap-4 border-t border-line px-5 py-5 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <Field label="Account name" hint="Shown in your list of accounts.">{(p) => <input {...p} value={f.label} onChange={(e) => set("label", e.target.value)} maxLength={80} placeholder="Orders mailbox" />}</Field>
          <Field label="Send from this address">{(p) => <input {...p} type="email" required value={f.from} onChange={(e) => set("from", e.target.value)} placeholder="orders@yourcompany.com" autoComplete="off" />}</Field>
          <Field label="Mail server (SMTP host)">{(p) => <input {...p} required value={f.host} onChange={(e) => set("host", e.target.value)} placeholder="smtp.yourcompany.com" autoComplete="off" />}</Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Port">{(p) => <select {...p} value={f.port} onChange={(e) => { const port = Number(e.target.value); setF((x) => ({ ...x, port, security: defaultSmtpSecurity(port) })); }}>{SMTP_PORTS.map((n) => <option key={n} value={n}>{n}</option>)}</select>}</Field>
            <Field label="Security">{(p) => <select {...p} value={f.security} onChange={(e) => set("security", e.target.value as "ssl" | "starttls")}><option value="starttls">STARTTLS</option><option value="ssl">SSL / TLS</option></select>}</Field>
          </div>
          <Field label="Username">{(p) => <input {...p} required value={f.user} onChange={(e) => set("user", e.target.value)} autoComplete="off" />}</Field>
          <Field label="Password" hint="Stored encrypted and never shown again.">{(p) => <input {...p} type="password" required value={f.pass} onChange={(e) => set("pass", e.target.value)} autoComplete="new-password" />}</Field>
          <Field label="Name people see (optional)">{(p) => <input {...p} value={f.senderName} onChange={(e) => set("senderName", e.target.value)} maxLength={100} />}</Field>
          <Field label="Who can use it">{(p) => <select {...p} value={f.scope} onChange={(e) => set("scope", e.target.value as "shared" | "personal")}><option value="shared">Everyone in the company</option><option value="personal">Only me</option></select>}</Field>
          <div className="space-y-3 sm:col-span-2">
            {err && <Problem>{err}</Problem>}
            {done && <Success>Added. We are checking the connection; it will show as Connected above when it works.</Success>}
            <Button variant="primary" type="submit" disabled={busy}>{busy ? "Adding…" : "Add mail server"}</Button>
          </div>
        </form>
      )}
    </section>
  );
}
