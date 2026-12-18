import type { Metadata } from "next";
import { Issues } from "@/features/issues";

export const metadata: Metadata = { title: "Issues" };

export default function Page() {
  return <Issues />;
}
