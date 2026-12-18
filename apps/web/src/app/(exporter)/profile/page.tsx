import type { Metadata } from "next";
import { Profile } from "@/features/profile";

export const metadata: Metadata = { title: "My profile" };

export default function Page() {
  return <Profile />;
}
