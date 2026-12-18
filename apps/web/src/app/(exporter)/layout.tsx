import { Suspense } from "react";
import { Shell } from "@/components/shell";
import { AppProvider } from "@/lib/store";

export default function ExporterLayout({ children }: LayoutProps<"/">) {
  return (
    <AppProvider>
      <Suspense>
        <Shell>
          <Suspense fallback={<p className="text-muted">Loading…</p>}>{children}</Suspense>
        </Shell>
      </Suspense>
    </AppProvider>
  );
}
