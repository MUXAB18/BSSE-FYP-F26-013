"use client";

import { Download, RotateCcw, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { Button, Panel } from "@/components/ui";
import { downloadFile } from "@/lib/csv";
import { applySettings, collectSettings, parseBackup, resetAllSettings, settingsFile } from "@/lib/settings";
import { Note } from "./settings-ui";

/** Keep a copy of the personal settings, move them to another browser, or go back to the standard setup. */
export function DataSettings() {
  const pick = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [sure, setSure] = useState(false);
  const saved = Object.keys(collectSettings()).length;
  const restore = async (file: File) => {
    if (file.size > 200_000) { setMsg({ ok: false, text: "This file is too big to be a settings file." }); return; }
    const r = parseBackup(await file.text());
    if (!r.ok) { setMsg({ ok: false, text: r.error }); return; }
    applySettings(r.settings);
    setMsg({ ok: true, text: `Restored ${Object.keys(r.settings).length} saved settings.` });
  };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2">
      <Panel title="Save a copy" sub="A small file with your look, menu, formats and CRM choices.">
        <p className="text-muted">{saved ? `${saved} settings are saved in this browser.` : "You are using the standard settings, so there is nothing to save yet."}</p>
        <Button className="mt-4" disabled={!saved} onClick={() => downloadFile("exora-settings.json", "application/json", settingsFile())}><Download size={16} aria-hidden />Download settings</Button>
      </Panel>
      <Panel title="Restore from a file" sub="Replaces the settings in this browser with the ones in the file.">
        <input ref={pick} type="file" accept="application/json,.json" className="sr-only" aria-label="Choose a settings file" onChange={(e) => { const f = e.target.files?.[0]; if (f) void restore(f); e.target.value = ""; }} />
        <Button onClick={() => pick.current?.click()}><Upload size={16} aria-hidden />Choose a file</Button>
        {msg && <p role="status" className={`mt-3 font-medium ${msg.ok ? "text-ok-ink" : "text-danger-ink"}`}>{msg.text}</p>}
        <Note>Only Exora settings are read. Anything else in the file is ignored.</Note>
      </Panel>
      <Panel title="Back to standard" className="lg:col-span-2" sub="Forgets every personal choice in this browser.">
        {sure ? (
          <div className="flex flex-wrap items-center gap-3"><span className="font-medium">Reset the look, menu, Home, CRM and format settings?</span>
            <Button variant="danger" onClick={() => { resetAllSettings(); setSure(false); setMsg({ ok: true, text: "Everything is back to standard." }); }}><RotateCcw size={16} aria-hidden />Yes, reset</Button><Button onClick={() => setSure(false)}>Keep my settings</Button></div>
        ) : <Button onClick={() => setSure(true)}><RotateCcw size={16} aria-hidden />Reset all settings</Button>}
        <Note>Orders, customers and your team are not touched. Only how Exora looks and behaves for you.</Note>
      </Panel>
    </div>
  );
}
