import { Suspense } from "react";
import { AutomationOnlyGate } from "@/components/automation-only-gate";
import { Shell } from "@/components/shell";
import { EmailSessionProvider } from "@/lib/email/session";
import { AppProvider } from "@/lib/store";

export default function ExporterLayout({ children }: LayoutProps<"/">) {
  return (
    <AppProvider>
      <EmailSessionProvider>
        <Suspense>
          <AutomationOnlyGate>
            <Shell>
              <Suspense fallback={<p className="text-muted">Loading…</p>}>{children}</Suspense>
            </Shell>
          </AutomationOnlyGate>
        </Suspense>
      </EmailSessionProvider>
    </AppProvider>
  );
}
