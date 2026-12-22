import type { Metadata } from "next";
import { EmailHub } from "@/features/email/hub";

export const metadata: Metadata = { title: "Email" };

export default function Page() {
  return <EmailHub />;
}
