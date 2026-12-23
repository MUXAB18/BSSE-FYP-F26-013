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

/** The bot on a soft blue disc, for places that need a round avatar. */
export function BotAvatar({ size = 40, className = "" }: { size?: number; className?: string }) {
  return (
    <span aria-hidden style={{ width: size, height: size }} className={`grid shrink-0 place-items-center rounded-full bg-gradient-to-b from-[#eef4ff] to-[#c8dbff] ring-1 ring-white/80 ${className}`}>
      <ExoraBot size={Math.round(size * 0.86)} />
    </span>
  );
}
