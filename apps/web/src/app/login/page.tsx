import type { Metadata } from "next";
import { Login } from "@/features/login";

export const metadata: Metadata = { title: "Sign in" };

export default function Page() {
  return <Login />;
}
