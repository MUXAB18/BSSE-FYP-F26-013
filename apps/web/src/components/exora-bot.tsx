"use client";

import { useId } from "react";

/**
 * The Exora robot: a white head with a dark blue visor, a winking face, antennas and blue ear pads.
 * It is drawn in code so it stays sharp at every size and needs no image file. The colours are fixed
 * (it is a mascot, not part of the accent colour), and it looks right on light and dark backgrounds.
 */
export function ExoraBot({ size = 40, className = "" }: { size?: number; className?: string }) {
  const u = useId().replace(/[^a-zA-Z0-9]/g, "");
  const g = (n: string) => `url(#${u}${n})`;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden focusable="false" className={className}>
      <defs>
        <linearGradient id={`${u}w`} x1="32" y1="12" x2="32" y2="60" gradientUnits="userSpaceOnUse"><stop stopColor="#ffffff" /><stop offset="1" stopColor="#cddcff" /></linearGradient>
        <linearGradient id={`${u}v`} x1="32" y1="17" x2="32" y2="41" gradientUnits="userSpaceOnUse"><stop stopColor="#2f4bd6" /><stop offset="1" stopColor="#0f1c6e" /></linearGradient>
        <linearGradient id={`${u}b`} x1="0" y1="0" x2="0" y2="1"><stop stopColor="#4a6cf5" /><stop offset="1" stopColor="#1f33b2" /></linearGradient>
      </defs>
      {/* shoulders and body sit behind the head */}
      <circle cx="17.5" cy="54" r="4.6" fill={g("b")} /><circle cx="46.5" cy="54" r="4.6" fill={g("b")} />
      <rect x="20" y="46" width="24" height="14.5" rx="7.5" fill={g("w")} stroke="#9fb4ea" strokeOpacity=".45" strokeWidth=".8" />
      <rect x="25.5" y="50.5" width="13" height="6" rx="3" fill={g("b")} />
      {/* antennas */}
      <path d="M21.5 13.5 17 5.5M42.5 13.5 47 5.5" stroke="#aebde6" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="16.6" cy="4.8" r="2.2" fill="#4a6cf5" /><circle cx="47.4" cy="4.8" r="2.2" fill="#4a6cf5" />
      {/* ear pads */}
      <rect x="4.5" y="24" width="8.5" height="15" rx="4.2" fill={g("b")} /><rect x="51" y="24" width="8.5" height="15" rx="4.2" fill={g("b")} />
      {/* head and visor */}
      <rect x="10.5" y="12" width="43" height="35" rx="15.5" fill={g("w")} stroke="#9fb4ea" strokeOpacity=".5" strokeWidth=".8" />
      <rect x="16" y="17" width="32" height="25" rx="10.5" fill={g("v")} />
      <path d="M21 21.2c2.4-1.7 5.6-2.3 9-2.1" stroke="#fff" strokeOpacity=".28" strokeWidth="1.6" strokeLinecap="round" />
      {/* face: a > eye, a glowing winking eye, a smile */}
      <path d="M23.5 25.2 30 29.4l-6.5 4.2" stroke="#d9ebff" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round" />
      <g className="bot-eye"><circle cx="40" cy="29.4" r="7" fill="#7fb2ff" opacity=".3" /><circle cx="40" cy="29.4" r="4.3" fill="#ffffff" /></g>
      <path d="M27 36.2q5 4.4 10 0" stroke="#d9ebff" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

const CLOUD = [[9.5, 14, 5.6], [16, 9.6, 6.6], [22.4, 13, 5.6], [16, 15.4, 6.2], [6, 22.6, 2.3], [2.6, 26, 1.45]] as const;

/** A thought cloud with three pulsing dots and two small bubbles trailing towards the robot. */
export function ThinkingCloud({ width = 28, className = "" }: { width?: number; className?: string }) {
  const u = useId().replace(/[^a-zA-Z0-9]/g, "");
  return (
    <svg width={width} height={Math.round((width * 30) / 32)} viewBox="-1 -1 32 30" fill="none" aria-hidden focusable="false" className={`bot-cloud ${className}`}>
      <defs><linearGradient id={`${u}c`} x1="15" y1="3" x2="15" y2="22" gradientUnits="userSpaceOnUse"><stop stopColor="#ffffff" /><stop offset="1" stopColor="#dbe7ff" /></linearGradient></defs>
      {/* the cloud is a union of circles: an outline layer first, then the white fill on top, so the edge is one clean line */}
      <g fill="#a9bdf0">{CLOUD.map(([x, y, r]) => <circle key={`${x}-${y}`} cx={x} cy={y} r={r + 0.9} />)}</g>
      <g fill={`url(#${u}c)`}>{CLOUD.map(([x, y, r]) => <circle key={`${x}-${y}`} cx={x} cy={y} r={r} />)}</g>
      <g fill="#3f63f0"><circle className="bot-dot" cx="11.4" cy="14.6" r="1.6" /><circle className="bot-dot bot-dot-2" cx="16" cy="14.6" r="1.6" /><circle className="bot-dot bot-dot-3" cx="20.6" cy="14.6" r="1.6" /></g>
    </svg>
  );
}

/** The bot on a soft blue disc, for places that need a round avatar. `thinking` adds the thought cloud at its top right. */
export function BotAvatar({ size = 40, className = "", thinking = false }: { size?: number; className?: string; thinking?: boolean }) {
  return (
    <span aria-hidden style={{ width: size, height: size }} className={`relative grid shrink-0 place-items-center rounded-full bg-gradient-to-b from-[#eef4ff] to-[#c8dbff] ring-1 ring-white/80 ${className}`}>
      <ExoraBot size={Math.round(size * 0.86)} />
      {thinking && <ThinkingCloud width={Math.round(size * 0.78)} className="pointer-events-none absolute -top-[40%] -right-[34%] drop-shadow-[0_2px_3px_rgb(30_50_130/0.3)]" />}
    </span>
  );
}
