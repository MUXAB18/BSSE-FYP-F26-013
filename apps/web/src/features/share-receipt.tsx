"use client";

import { Check, Copy, Mail, MessageCircle, Printer, Share2 } from "lucide-react";
import { useState } from "react";
import { btn, Button, Modal } from "@/components/ui";
import { printReport } from "./share-report";

/** A payment receipt, ready to send from the person's own email, WhatsApp or share sheet. Exora sends nothing itself. */
export function ShareReceipt({ subject, body, email, phone, onClose }: { subject: string; body: string; email?: string; phone?: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const wa = (phone ?? "").replace(/\D/g, "");
  const canShare = typeof navigator !== "undefined" && !!navigator.share;
  const text = `${subject}\n\n${body}`;
  const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* the text is on screen to copy by hand */ } };
  const row = "flex min-h-11 w-full items-center justify-center gap-2";
  return (
    <Modal title="Share payment receipt" onClose={onClose}>
      <pre className="max-h-[260px] overflow-y-auto rounded-[16px] bg-sunken p-3 text-[13px] leading-relaxed whitespace-pre-wrap" style={{ fontFamily: "inherit" }}>{text}</pre>
      <div className="mt-4 grid gap-2">
        {email ? <a href={`mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`} className={`${btn("primary")} ${row}`}><Mail size={17} aria-hidden />Send by email</a> : <Button disabled className={row}><Mail size={17} aria-hidden />No email on file</Button>}
        {wa ? <a href={`https://wa.me/${wa}?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer" className={`${btn("secondary")} ${row}`}><MessageCircle size={17} aria-hidden />Send by WhatsApp</a> : <Button disabled className={row}><MessageCircle size={17} aria-hidden />No phone on file</Button>}
        {canShare && <Button onClick={() => void navigator.share({ title: subject, text }).catch(() => undefined)} className={row}><Share2 size={17} aria-hidden />Share to another app</Button>}
        <Button onClick={copy} className={row}>{copied ? <Check size={17} aria-hidden /> : <Copy size={17} aria-hidden />}{copied ? "Copied" : "Copy text"}</Button>
        <Button onClick={() => printReport(subject, body)} className={row}><Printer size={17} aria-hidden />Print or save as PDF</Button>
      </div>
    </Modal>
  );
}
