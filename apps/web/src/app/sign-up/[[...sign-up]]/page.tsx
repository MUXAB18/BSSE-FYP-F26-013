import { SignUp } from "@clerk/nextjs";
import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthFrame } from "@/components/auth-frame";

export const metadata: Metadata = { title: "Create account" };

export default function SignUpPage() {
  return (
    <AuthFrame>
      <Suspense>
        <SignUp signInUrl="/login" />
      </Suspense>
    </AuthFrame>
  );
}
