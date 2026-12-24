import Link from "next/link";
import { LogoMark } from "@/components/logo";
import type { ReactNode } from "react";

/** The page around Clerk's sign-in and sign-up: the Exora mark, then one frosted-glass card. */
export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <main className="relative min-h-dvh overflow-hidden px-5 py-8 sm:px-10">
      <Link href="/login" className="inline-flex items-center gap-2.5 text-[14px] font-semibold"><LogoMark className="h-14 w-14 rounded-[18px]" />Exora</Link>
      <div className="glass-strong rounded-card mx-auto mt-6 w-full max-w-[420px] p-7 lg:mt-[7dvh]">{children}</div>
      <p className="mt-6 text-center text-[11px] text-muted">© 2027 Exora · Final year project demo</p>
    </main>
  );
}
