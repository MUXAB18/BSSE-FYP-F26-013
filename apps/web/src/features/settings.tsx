"use client";

import { BadgeCheck, Plus } from "lucide-react";
import { useState } from "react";
import { Avatar, Button, Field, Modal, PageHeader, Panel, Pill, Tabs } from "@/components/ui";
import { org, sections, templates } from "@/lib/demo/catalog";
import { fmtDate, num } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Member } from "@/lib/types";
import { memberContactOk } from "./profile";

export function Settings() {
  const { members } = useApp();
  const [tab, setTab] = useState<"org" | "team" | "templates">("org");
  const [invite, setInvite] = useState(false);
  return (
    <>
      <PageHeader title="Settings"><Tabs label="Settings" value={tab} onChange={setTab} items={[["org", "Organisation"], ["team", "Team"], ["templates", "Product templates"]]} /></PageHeader>
      {tab === "org" && <div className="grid items-start gap-5 lg:grid-cols-2">
        <Panel title="Organisation"><dl className="space-y-3">{[["Name", org.name], ["City", org.city], ["NTN", org.ntn], ["Chamber", org.chamber], ["Membership no.", org.membershipNo]].map(([k, v]) => <div key={k} className="grid gap-x-4 sm:grid-cols-[130px_1fr]"><dt className="text-muted">{k}</dt><dd>{v}</dd></div>)}</dl></Panel>
        <Panel title="Verification"><p className="flex items-center gap-2 font-medium"><BadgeCheck size={18} className="text-ok" aria-hidden />Verified by Exora on {fmtDate(org.verifiedAt)}</p><p className="mt-2 text-muted">Buyers see this badge with your chamber’s name. It is valid until {fmtDate(org.verificationExpiresAt)} 2027, then your documents are checked again.</p></Panel>
        <Panel title="Departments" className="lg:col-span-2" flush><table className="w-full"><thead><tr><th className="th pl-5!">Department</th><th className="th pr-5! text-right!">Capacity per day</th></tr></thead><tbody>{sections.map((s) => <tr key={s.id}><td className="td pl-5!">{s.name}</td><td className="td pr-5! text-right">{num(s.capacityPerDay)}</td></tr>)}</tbody></table></Panel>
      </div>}
      {tab === "team" && <Panel flush title="Team" action={<Button onClick={() => setInvite(true)}><Plus size={16} aria-hidden />Add member</Button>}><div className="overflow-x-auto"><table className="w-full"><thead><tr><th className="th pl-5!">Name</th><th className="th">Role</th><th className="th pr-5!">Status</th></tr></thead><tbody>{members.map((m) => <tr key={m.id}><td className="td pl-5!"><span className="flex items-center gap-3"><Avatar name={m.name} photo={m.photo} size={42} /><span><span className="block font-semibold">{m.name}</span><span className="block text-[13px] text-muted">{m.contact}</span></span></span></td><td className="td capitalize">{m.role}</td><td className="td pr-5!"><Pill tone={m.status === "active" ? "ok" : "info"}>{m.status === "active" ? "Active" : "Invited"}</Pill></td></tr>)}</tbody></table></div></Panel>}
      {tab === "templates" && <div className="grid items-start gap-6 md:grid-cols-2 2xl:grid-cols-3">{templates.map((t) => <Panel key={t.id} title={t.name} sub={`${t.stages.length} stages, then shipment`}><ol className="space-y-1.5">{t.stages.map((s, i) => <li key={s.code} className="flex items-baseline gap-3"><span className="w-4 text-right text-[13px] text-muted tabular-nums">{i + 1}</span><span className="flex-1">{s.name}{s.outsourceable && <span className="text-[13px] text-muted">, can go to a vendor</span>}</span><span className="text-[13px] text-muted tabular-nums">{num(s.ratePerDay)} / day</span></li>)}</ol></Panel>)}</div>}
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
