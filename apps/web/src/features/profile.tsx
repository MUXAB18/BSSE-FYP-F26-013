"use client";

import { BadgeCheck, Briefcase, Building2, ClipboardList, Package, Pencil, Target, User, AtSign, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { btn, Button, Field, Modal, PageHeader, Panel, PhotoPicker, Pill } from "@/components/ui";
import { org, productLine } from "@/lib/demo/catalog";
import { isOpen } from "@/lib/domain/leads";
import { isActive } from "@/lib/domain/orders";
import { num } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { Member } from "@/lib/types";
import { Agenda, Inbox, RunningCard } from "./dashboard";

/** The signed-in person. Until sign-in exists this is the organisation's owner. */
export function Profile() {
  const { members, orders, leads, promises, dispatch } = useApp();
  const [edit, setEdit] = useState(false);
  const me = members[0];
  const role = me.role[0].toUpperCase() + me.role.slice(1);
  const next = orders.filter((o) => o.status === "in_production" && promises.has(o.id)).sort((a, b) => a.promisedShipDate!.localeCompare(b.promisedShipDate!)).slice(0, 3);
  const details: [LucideIcon, string, string][] = [[User, "Full name", me.name], [AtSign, "Email or phone", me.contact], [Briefcase, "Role", role], [Building2, "Organisation", `${org.name}, ${org.city}`], [Package, "Exports", productLine]];
  const counts: [LucideIcon, string, number, string][] = [[ClipboardList, "Active orders", orders.filter(isActive).length, "/orders"], [Target, "Open leads", leads.filter(isOpen).length, "/leads"]];
  return (
    <>
      <PageHeader title="My profile"><Link href="/settings" className={btn()}>Organisation settings</Link></PageHeader>
      <div className="grid items-start gap-5 xl:grid-cols-[380px_minmax(0,1fr)]">
        <div className="grid gap-5 md:max-xl:grid-cols-2">
          <Panel>
            <div className="flex items-center gap-5">
              <PhotoPicker name={me.name} photo={me.photo} size={108} onPick={(photo) => dispatch({ type: "updateMember", memberId: me.id, patch: { photo } })} />
              <div className="min-w-0"><h2 className="text-2xl leading-tight font-semibold tracking-tight">{me.name}</h2><p className="mb-2 text-muted">{role}</p><Pill tone="ok" icon={BadgeCheck}>Verified exporter</Pill></div>
            </div>
            <div className="mt-6 grid grid-cols-2 gap-3">{counts.map(([Icon, label, n, href]) => (
              <Link key={label} href={href} className="rounded-[20px] bg-sunken p-4 transition-colors hover:bg-primary-soft"><Icon size={18} aria-hidden /><span className="figure mt-3 block text-[38px]">{num(n)}</span><span className="mt-1.5 block text-[13px] text-muted">{label}</span></Link>))}</div>
          </Panel>
          <Panel title="Detailed information" action={<Button onClick={() => setEdit(true)}><Pencil size={15} aria-hidden />Edit</Button>}>
            <dl className="space-y-2">{details.map(([Icon, k, v]) => (
              <div key={k} className="flex items-center gap-3 rounded-[18px] bg-sunken p-2.5"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-surface"><Icon size={17} aria-hidden /></span><div className="min-w-0"><dt className="text-[13px] text-muted">{k}</dt><dd className="leading-snug font-semibold break-words">{v}</dd></div></div>))}</dl>
          </Panel>
        </div>
        <div className="min-w-0 space-y-5">
          <Panel title="Ongoing orders" action={<Link href="/orders?status=in_production" className={btn()}>See all</Link>}><div className="grid gap-4 md:grid-cols-3">{next.map((o) => <RunningCard key={o.id} o={o} />)}</div>{!next.length && <p className="text-muted">Nothing is in production.</p>}</Panel>
          <div className="grid items-start gap-5 lg:grid-cols-2"><Agenda /><Inbox /></div>
        </div>
      </div>
      {edit && <EditMe me={me} onClose={() => setEdit(false)} />}
    </>
  );
}

function EditMe({ me, onClose }: { me: Member; onClose: () => void }) {
  const { dispatch } = useApp();
  const [name, setName] = useState(me.name);
  const [contact, setContact] = useState(me.contact);
  const [er, setEr] = useState<{ name?: string; contact?: string }>({});
  return (
    <Modal title="Edit my details" onClose={onClose}><form noValidate className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      const x = { name: name.trim() ? undefined : "Enter your name.", contact: memberContactOk(contact) ? undefined : "Enter an email address or phone number." };
      setEr(x); if (x.name || x.contact) return;
      dispatch({ type: "updateMember", memberId: me.id, patch: { name: name.trim(), contact: contact.trim() } }); onClose();
    }}>
      <Field label="Name" error={er.name}>{(p) => <input {...p} autoFocus value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label="Email or phone" error={er.contact}>{(p) => <input {...p} value={contact} onChange={(e) => setContact(e.target.value)} />}</Field>
      <Button type="submit" variant="primary">Save changes</Button>
    </form></Modal>
  );
}
export const memberContactOk = (v: string) => /^\S+@\S+\.\S+$/.test(v.trim()) || /^\+?[\d\s-]{10,}$/.test(v.trim());
