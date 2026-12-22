"use client";

import { MailWarning } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEmailSession } from "@/lib/email/session";

/**
 * The reconnect notice. When a connected email account has stopped working (the person revoked access, a password changed), every page says so
 * in one plain sentence with a button, instead of letting the next email fail. It stays out of the way on the Email settings page itself,
 * where the account cards say the same thing with their own buttons.
 */
export function EmailNotice() {
  const { status } = useEmailSession();
  const path = usePathname(), tab = useSearchParams().get("tab");
  if (!status || !status.problems.length) return null;
  if (path === "/settings" && tab === "email") return null;
  const first = status.problems[0]!;
  return (
    <div role="status" className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[20px] bg-warn-soft px-4 py-3 text-warn-ink">
      <MailWarning size={20} aria-hidden className="shrink-0" />
      <p className="min-w-0 flex-1 text-[14px] leading-snug">{first.issue.message}{status.problems.length > 1 ? ` (${status.problems.length - 1} more account${status.problems.length > 2 ? "s" : ""} need attention too.)` : ""}</p>
      <Link href="/settings?tab=email" className="inline-flex min-h-[40px] items-center rounded-full bg-surface px-4 text-[13px] font-semibold text-fg ring-1 ring-line ring-inset hover:bg-solid">{first.issue.actionLabel ?? "Fix this"}</Link>
    </div>
  );
}
