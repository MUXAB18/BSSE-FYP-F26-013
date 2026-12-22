import { Suspense } from "react";
import { Shell } from "@/components/shell";
import { EmailSessionProvider } from "@/lib/email/session";
import { AppProvider } from "@/lib/store";

export default function ExporterLayout({ children }: LayoutProps<"/">) {
  return (
    <AppProvider>
      <EmailSessionProvider>
        <Suspense>
          <Shell>
            <Suspense fallback={<p className="text-muted">Loading…</p>}>{children}</Suspense>
          </Shell>
        </Suspense>
      </EmailSessionProvider>
    </AppProvider>
  );
}
