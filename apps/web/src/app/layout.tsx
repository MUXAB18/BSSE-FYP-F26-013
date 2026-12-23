import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import { Urbanist } from "next/font/google";
import "./globals.css";
import { clerkAppearance, clerkLocalization } from "@/lib/clerk-appearance";
import { LOOK_SCRIPT } from "@/lib/look";

const urbanist = Urbanist({ variable: "--font-urbanist", subsets: ["latin"] });
export const metadata: Metadata = {
  title: { default: "Exora", template: "%s · Exora" },
  description: "Order tracking, automation and traceability for Sialkot exporters.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${urbanist.variable} h-full antialiased`} suppressHydrationWarning>
      <body className="min-h-full">
        <ClerkProvider appearance={clerkAppearance} localization={clerkLocalization}>
          <script dangerouslySetInnerHTML={{ __html: LOOK_SCRIPT }} />
          {children}
        </ClerkProvider>
      </body>
    </html>
  );
}
