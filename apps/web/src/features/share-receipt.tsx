"use client";

import { Download, Image as ImageIcon, Mail, MessageCircle, Share2 } from "lucide-react";
import { useEffect, useState } from "react";
import { btn, Button, Modal } from "@/components/ui";
import { receiptFiles, type ReceiptDoc } from "@/lib/receipt-doc";

interface Made { pdf: File; png: File; pdfUrl: string; pngUrl: string }
const save = (url: string, name: string) => { const a = document.createElement("a"); a.href = url; a.download = name; a.click(); };

/**
 * The designed receipt, sent as a file from the person's own apps; Exora sends nothing itself. Where the device can share
 * files, the PDF goes straight to WhatsApp, Mail and the rest. An email or WhatsApp link cannot carry a file, so those
 * two download the PDF first and open the chat or draft for it to be attached.
 */
export function ShareReceipt({ doc, subject, body, email, phone, onClose }: { doc: ReceiptDoc; subject: string; body: string; email?: string; phone?: string; onClose: () => void }) {
  const [made, setMade] = useState<Made | null>(null), [failed, setFailed] = useState(false);
  const key = JSON.stringify(doc);
  useEffect(() => {
    let live = true, urls: string[] = [];
    receiptFiles(JSON.parse(key) as ReceiptDoc).then((f) => {
      if (!live) return;
      urls = [URL.createObjectURL(f.pdf), URL.createObjectURL(f.png)];
      setMade({ ...f, pdfUrl: urls[0]!, pngUrl: urls[1]! });
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; urls.forEach((u) => URL.revokeObjectURL(u)); };
  }, [key]);

  const wa = (phone ?? "").replace(/\D/g, "");
  const canShare = (f: File) => typeof navigator !== "undefined" && !!navigator.canShare?.({ files: [f] });
  const share = (f: File) => void navigator.share({ files: [f], title: subject }).catch(() => undefined);
  const unpaid = !doc.payments.length, title = unpaid ? "Share unpaid invoice" : "Share payment receipt";
  const note = unpaid ? `Please find attached the payment due for ${doc.number}.` : `Please find your payment receipt ${doc.number} attached.`;
  const row = "flex min-h-11 w-full items-center justify-center gap-2";
  return (
    <Modal title={title} onClose={onClose}>
      {failed ? <p role="alert" className="text-[13px] text-danger-ink">The file could not be made in this browser. Use the PDF button on the invoice instead.</p>
        : !made ? <p role="status" className="py-10 text-center text-muted">Preparing the file…</p> : (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element -- a picture made in this browser, nothing to optimise */}
            <img src={made.pngUrl} alt={unpaid ? `Unpaid invoice ${doc.number}: ${doc.due} due` : `Receipt ${doc.number}: ${doc.total} received, ${doc.due} still due`} className="mx-auto max-h-[300px] rounded-[10px] border border-line bg-white" />
            <div className="mt-4 grid gap-2">
              {canShare(made.pdf) && <Button variant="primary" onClick={() => share(made.pdf)} className={row}><Share2 size={17} aria-hidden />Share PDF (WhatsApp, Mail and more)</Button>}
              <div className="grid grid-cols-2 gap-2">
                <Button onClick={() => save(made.pdfUrl, made.pdf.name)} className={row}><Download size={17} aria-hidden />Download PDF</Button>
                {canShare(made.png) ? <Button onClick={() => share(made.png)} className={row}><ImageIcon size={17} aria-hidden />Share image</Button>
                  : <Button onClick={() => save(made.pngUrl, made.png.name)} className={row}><ImageIcon size={17} aria-hidden />Download image</Button>}
                {wa ? <a href={`https://wa.me/${wa}?text=${encodeURIComponent(note)}`} target="_blank" rel="noreferrer" onClick={() => save(made.pdfUrl, made.pdf.name)} className={`${btn("secondary")} ${row}`}><MessageCircle size={17} aria-hidden />WhatsApp chat</a> : <Button disabled className={row}><MessageCircle size={17} aria-hidden />No phone</Button>}
                {email ? <a href={`mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`} onClick={() => save(made.pdfUrl, made.pdf.name)} className={`${btn("secondary")} ${row}`}><Mail size={17} aria-hidden />Email draft</a> : <Button disabled className={row}><Mail size={17} aria-hidden />No email</Button>}
              </div>
              <p className="text-[12px] text-muted">WhatsApp chat and Email draft download the PDF first. Attach that file to the message.</p>
            </div>
          </>
        )}
    </Modal>
  );
}
