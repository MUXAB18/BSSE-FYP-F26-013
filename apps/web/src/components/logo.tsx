/**
 * The Exora emblem (cut from docs/assets/logo.png) on a white tile, so its navy and gold read in light and dark mode.
 * It is decoration: the name or the link around it says "Exora". `className` sets the size and corner radius.
 */
export function LogoMark({ className = "h-9 w-9 rounded-[12px]" }: { className?: string }) {
  return (
    <span className={`grid shrink-0 place-items-center bg-white p-[3px] shadow-float ${className}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a small static file; no resizing needed */}
      <img src="/brand/emblem.png" alt="" width={256} height={256} className="h-full w-full object-contain" />
    </span>
  );
}
