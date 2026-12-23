"use client";

import { BadgeCheck, Building2, DatabaseBackup, Globe, LayoutDashboard, Mail, Package, Palette, Plus, Target, UsersRound, type LucideIcon } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Avatar, Button, Field, Modal, PageHeader, Panel, Pill } from "@/components/ui";
import { org, productLine, stageName, templates, TODAY } from "@/lib/demo/catalog";
import { diffDays, fmtDate, fmtFull, num, plural } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Member, Section } from "@/lib/types";
import { EmailConnect } from "./email/connect";
import { memberContactOk } from "./profile";
import { CrmSettings } from "./settings-crm";
import { DataSettings } from "./settings-data";
import { Appearance } from "./settings-look";
import { MenuAndHome } from "./settings-menu";
import { RegionalSettings } from "./settings-regional";

type Tab = "org" | "team" | "templates" | "email" | "look" | "menu" | "regional" | "crm" | "data";
const GROUPS: { title: string; items: [Tab, string, LucideIcon, string][] }[] = [
  { title: "Your company", items: [["org", "Organisation", Building2, "Profile, verification and daily capacity"], ["team", "Team", UsersRound, "Who can sign in and what they can do"], ["templates", "Product templates", Package, "The steps each product goes through"], ["email", "Email", Mail, "Connect the mailbox Exora reads and sends from"]] },
  { title: "Make it yours", items: [["look", "Appearance", Palette, "Colour, theme, spacing, text size and corners"], ["menu", "Menu and Home", LayoutDashboard, "Choose and order your pages and Home cards"], ["regional", "Dates and numbers", Globe, "How dates, times, numbers and money are written"]] },
  { title: "Sales", items: [["crm", "Leads and pipeline", Target, "Step names, sources, follow-ups and scoring"]] },
  { title: "Your settings", items: [["data", "Backup and reset", DatabaseBackup, "Save, restore or clear your personal settings"]] },
];
const ALL = GROUPS.flatMap((g) => g.items);

/** The daily capacity of one department. It is kept as typed until the person leaves the box, then checked. */
function Capacity({ s }: { s: Section }) {
  const { dispatch } = useApp();
  const [draft, setDraft] = useState<string | null>(null);
  const bad = draft !== null && !(/^\d+$/.test(draft.trim()) && Number(draft) >= 1 && Number(draft) <= 1_000_000);
  const commit = () => { if (draft !== null && !bad) dispatch({ type: "setCapacity", sectionId: s.id, capacityPerDay: Number(draft) }); setDraft(null); };
  return (
    <span className="inline-flex flex-col items-end">
      <input aria-label={`Pieces per day for ${s.name}`} aria-invalid={bad} inputMode="numeric" className="field w-28 text-right tabular-nums" value={draft ?? String(s.capacityPerDay)} onFocus={(e) => e.target.select()} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setDraft(null); }} />
      {bad && <span role="alert" className="mt-1 text-[12px] text-danger-ink">Whole number, 1 or more</span>}
    </span>
  );
}

function Organisation() {
  const { sections } = useApp();
  const slowest = sections.length ? sections.reduce((a, b) => (b.capacityPerDay < a.capacityPerDay ? b : a)) : null;
  const left = diffDays(TODAY, org.verificationExpiresAt);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2">
      <Panel title="Company profile" sub="Buyers see your name, city and chamber on their tracking page and on reports.">
        <dl className="space-y-3">{[["Name", org.name], ["City", org.city], ["Exports", productLine], ["NTN", org.ntn], ["Chamber", org.chamber], ["Membership no.", org.membershipNo]].map(([k, v]) => <div key={k} className="grid gap-x-4 sm:grid-cols-[130px_1fr]"><dt className="text-muted">{k}</dt><dd>{v}</dd></div>)}</dl>
        <p className="mt-4 text-[13px] text-muted">These details were checked when your company was verified, so they are not editable here.</p>
      </Panel>
      <Panel title="Verification" sub="The badge that tells buyers your company is real.">
        <p className="flex items-center gap-2 font-medium"><BadgeCheck size={18} className="text-ok" aria-hidden />Verified by Exora on {fmtDate(org.verifiedAt)}</p>
        <p className="mt-2 text-muted">Buyers see this badge with your chamber’s name. It is valid until {fmtFull(org.verificationExpiresAt)}, then your documents are checked again.</p>
        <p className="mt-3"><Pill tone={left > 60 ? "ok" : "warn"}>{left > 0 ? `${plural(left, "day")} left` : "Needs a new check"}</Pill></p>
      </Panel>
      <Panel title="Departments and daily capacity" className="lg:col-span-2" flush sub={<>How many pieces each department can finish in a day. Exora uses these numbers to work out the ship dates it promises, so keep them close to real life.{slowest && <> The slowest is <b>{slowest.name}</b> at {num(slowest.capacityPerDay)} a day.</>}</>}>
        <div className="overflow-x-auto"><table className="w-full"><thead><tr><th className="th pl-5!">Department</th><th className="th">Steps it does</th><th className="th pr-5! text-right!">Pieces per day</th></tr></thead>
          <tbody>{sections.map((s) => <tr key={s.id}><td className="td pl-5! font-medium">{s.name}{slowest?.id === s.id && <span className="ml-2 align-middle"><Pill tone="warn">Slowest</Pill></span>}</td><td className="td text-muted">{s.stageCodes.map(stageName).join(", ") || "None"}</td><td className="td pr-5! text-right"><Capacity s={s} /></td></tr>)}</tbody></table></div>
        <p className="px-5 pt-3 pb-3 text-[13px] text-muted">Change a number and leave the box to save it. Promised dates on running orders are worked out again.</p>
      </Panel>
    </div>
  );
}

export function Settings() {
  const { members } = useApp();
  const router = useRouter();
  const asked = useSearchParams().get("tab");
  const tab = ALL.find(([k]) => k === asked)?.[0] ?? "org";
  const setTab = (t: Tab) => router.replace(t === "org" ? "/settings" : `/settings?tab=${t}`, { scroll: false });
  const [invite, setInvite] = useState(false);
  const current = ALL.find(([k]) => k === tab)!;
  return (
    <>
      <PageHeader title="Settings" sub={current[3]} />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[230px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="lg:sticky lg:top-24">
          <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6 lg:mx-0 lg:flex-col lg:gap-5 lg:overflow-visible lg:px-0 lg:pb-0">
            {GROUPS.map((g) => (
              <div key={g.title} className="flex shrink-0 gap-2 lg:block">
                <p className="mb-1.5 hidden px-3 text-[12px] font-semibold tracking-wide text-muted uppercase lg:block">{g.title}</p>
                {g.items.map(([k, label, Icon]) => (
                  <button key={k} type="button" aria-current={tab === k ? "page" : undefined} onClick={() => setTab(k)} className={`flex min-h-11 shrink-0 items-center gap-3 rounded-full px-4 text-[14px] font-semibold whitespace-nowrap transition-colors lg:w-full ${tab === k ? "bg-primary text-on-primary" : "bg-surface hover:bg-sunken lg:bg-transparent"}`}>
                    <Icon size={17} aria-hidden strokeWidth={1.7} className="shrink-0" />{label}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </nav>
        <div className="min-w-0">
          {tab === "org" && <Organisation />}
          {tab === "team" && <Panel flush title="Team" action={<Button onClick={() => setInvite(true)}><Plus size={16} aria-hidden />Add member</Button>}><div className="overflow-x-auto"><table className="w-full"><thead><tr><th className="th pl-5!">Name</th><th className="th">Role</th><th className="th pr-5!">Status</th></tr></thead><tbody>{members.map((m) => <tr key={m.id}><td className="td pl-5!"><span className="flex items-center gap-3"><Avatar name={m.name} photo={m.photo} size={42} /><span><span className="block font-semibold">{m.name}</span><span className="block text-[13px] text-muted">{m.contact}</span></span></span></td><td className="td capitalize">{m.role}</td><td className="td pr-5!"><Pill tone={m.status === "active" ? "ok" : "info"}>{m.status === "active" ? "Active" : "Invited"}</Pill></td></tr>)}</tbody></table></div></Panel>}
          {tab === "templates" && <div className="grid items-start gap-6 md:grid-cols-2 2xl:grid-cols-3">{templates.map((t) => <Panel key={t.id} title={t.name} sub={`${t.stages.length} stages, then shipment`}><ol className="space-y-1.5">{t.stages.map((s, i) => <li key={s.code} className="flex items-baseline gap-3"><span className="w-4 text-right text-[13px] text-muted tabular-nums">{i + 1}</span><span className="flex-1">{s.name}{s.outsourceable && <span className="text-[13px] text-muted">, can go to a vendor</span>}</span><span className="text-[13px] text-muted tabular-nums">{num(s.ratePerDay)} / day</span></li>)}</ol></Panel>)}</div>}
          {tab === "email" && <EmailConnect />}
          {tab === "look" && <Appearance />}
          {tab === "menu" && <MenuAndHome />}
          {tab === "regional" && <RegionalSettings />}
          {tab === "crm" && <CrmSettings />}
          {tab === "data" && <DataSettings />}
        </div>
      </div>
      {invite && <Invite onClose={() => setInvite(false)} />}
    </>
  );
}

function Invite({ onClose }: { onClose: () => void }) {
  const { dispatch } = useApp();
  const [name, setName] = useState(""); const [contact, setContact] = useState(""); const [role, setRole] = useState<Member["role"]>("supervisor");
  const [er, setEr] = useState<{ name?: string; contact?: string }>({});
  return (
    <Modal title="Add team member" onClose={onClose}><form noValidate className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      const x = { name: name.trim() ? undefined : "Enter a name.", contact: memberContactOk(contact) ? undefined : "Enter an email address or phone number." };
      setEr(x); if (x.name || x.contact) return;
      dispatch({ type: "inviteMember", member: { id: crypto.randomUUID(), name: name.trim(), contact: contact.trim(), role, status: "invited" } }); onClose();
    }}>
      <Field label="Name" error={er.name}>{(p) => <input {...p} autoFocus value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label="Email or phone" error={er.contact} hint="Workers sign in with their phone number.">{(p) => <input {...p} value={contact} onChange={(e) => setContact(e.target.value)} />}</Field>
      <Field label="Role">{(p) => <select {...p} value={role} onChange={(e) => setRole(e.target.value as Member["role"])}><option value="manager">Manager</option><option value="supervisor">Supervisor</option><option value="worker">Worker</option></select>}</Field>
      <p className="text-[13px] text-muted">Demo: the member is listed as invited. No message is sent.</p>
      <Button type="submit" variant="primary">Add member</Button>
    </form></Modal>
  );
}
