"use client";

import { Button, Panel } from "@/components/ui";
import { isHex } from "@/lib/look";
import { resetLook, useCustomAccent, usePref, useThemeMode, type ThemeMode } from "@/lib/prefs";
import { Choice, Note, Toggle } from "./settings-ui";

const ACCENTS = [["", "Yellow", "#ffcb21"], ["lime", "Lime", "#cbf472"], ["sky", "Sky", "#aed6fb"], ["coral", "Coral", "#ffb0aa"], ["lilac", "Lilac", "#d3c6ff"]] as const;

/** How the app looks. Every choice is applied at once and kept in this browser. */
export function Appearance() {
  const [mode, setMode] = useThemeMode();
  const [accent, setAccent] = usePref("accent");
  const [custom, setCustom] = useCustomAccent();
  const [density, setDensity] = usePref("density");
  const [text, setText] = usePref("text");
  const [radius, setRadius] = usePref("radius");
  const [bg, setBg] = usePref("bg");
  const [glass, setGlass] = usePref("glass");
  const [motion, setMotion] = usePref("motion");
  const [contrast, setContrast] = usePref("contrast");
  const own = accent === "custom";
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-2">
      <Panel title="Accent colour" sub="Used for buttons, counts and highlights. Late, at risk and on track keep their own colours." className="xl:col-span-2">
        <div role="group" aria-label="Accent colour" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {ACCENTS.map(([v, label, hex]) => (
            <button key={v} type="button" aria-pressed={accent === v} onClick={() => setAccent(v)} className={`rounded-[22px] bg-sunken p-2 text-left ${accent === v ? "ring-2 ring-primary ring-inset" : "hover:bg-primary-soft"}`}>
              <span className="block h-12 rounded-[16px]" style={{ background: hex }} aria-hidden /><span className="mt-2 mb-1 block px-1 font-semibold">{label}</span>
            </button>
          ))}
          <label className={`relative cursor-pointer rounded-[22px] bg-sunken p-2 text-left focus-within:ring-2 focus-within:ring-primary ${own ? "ring-2 ring-primary ring-inset" : "hover:bg-primary-soft"}`}>
            <span className="block h-12 rounded-[16px]" aria-hidden style={{ background: isHex(custom) ? custom : "conic-gradient(from 90deg, #ff8a8a, #ffd45c, #b8f27a, #7cd4ff, #b9a4ff, #ff8a8a)" }} />
            <span className="mt-2 mb-1 block px-1 font-semibold">Your colour</span>
            <span className="block px-1 text-[12px] text-muted">{isHex(custom) ? custom.toUpperCase() : "Pick any"}</span>
            <input type="color" aria-label="Pick your own accent colour" value={isHex(custom) ? custom : "#ffcb21"} onChange={(e) => setCustom(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
          </label>
        </div>
      </Panel>
      <Panel title="Theme" sub="Match device turns dark and light along with your phone or computer.">
        <Choice name="Theme" cols={3} value={mode} onChange={(v) => setMode(v as ThemeMode)} items={[["light", "Light", "Warm and bright"], ["dark", "Dark", "Easier at night"], ["auto", "Match device", "Follows your system"]]} />
      </Panel>
      <Panel title="Spacing" sub="How much room there is around cards, rows and buttons.">
        <Choice name="Spacing" cols={3} value={density} onChange={setDensity} items={[["compact", "Compact", "Fits more"], ["", "Comfortable", "The standard"], ["roomy", "Roomy", "Easier to tap"]]} />
      </Panel>
      <Panel title="Text size" sub="Makes the page content bigger. The menu and top bar stay the same.">
        <Choice name="Text size" cols={3} value={text} onChange={setText} items={[["", "Standard", "As designed"], ["large", "Large", "A tenth bigger"], ["larger", "Larger", "A fifth bigger"]]} />
      </Panel>
      <Panel title="Corners" sub="How round cards and fields are. Buttons and chips stay round.">
        <Choice name="Corners" cols={3} value={radius} onChange={setRadius} items={[["sharp", "Sharp", "Tidy and compact"], ["", "Rounded", "The standard"], ["soft", "Extra round", "Soft and friendly"]]} />
      </Panel>
      <Panel title="Comfort" sub="Switch off what you find distracting.">
        <div className="-mx-1 space-y-0.5">
          <Toggle label="Plain background" note="No coloured glow behind the page" on={bg === "plain"} onChange={(on) => setBg(on ? "plain" : "")} />
          <Toggle label="Solid cards" note="No frosted glass. Lighter on older phones" on={glass === "solid"} onChange={(on) => setGlass(on ? "solid" : "")} />
          <Toggle label="Reduce motion" note="Turns off sliding and fading" on={motion === "reduce"} onChange={(on) => setMotion(on ? "reduce" : "")} />
          <Toggle label="Higher contrast" note="Darker small text and stronger lines" on={contrast === "high"} onChange={(on) => setContrast(on ? "high" : "")} />
        </div>
      </Panel>
      <Panel title="Start again">
        <p className="text-muted">Puts the colour, theme, spacing, text size, corners and comfort choices back to how Exora first looked.</p>
        <Button className="mt-4" onClick={resetLook}>Reset appearance</Button>
        <Note>These choices are saved in this browser only, so each person on your team sets their own.</Note>
      </Panel>
    </div>
  );
}
