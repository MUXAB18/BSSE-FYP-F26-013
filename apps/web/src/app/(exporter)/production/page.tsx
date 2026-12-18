import type { Metadata } from "next";
import { Production } from "@/features/production";

export const metadata: Metadata = { title: "Production" };

export default function Page() {
  return <Production />;
}
