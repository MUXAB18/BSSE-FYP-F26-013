import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import { Urbanist } from "next/font/google";
import "./globals.css";
import { clerkAppearance, clerkLocalization } from "@/lib/clerk-appearance";

const urbanist = Urbanist({ variable: "--font-urbanist", subsets: ["latin"] });
// Applies the saved look before first paint. Anything not in this list is ignored.
const LOOK_SCRIPT = `try{var o={theme:["dark"],nav:["mini"],accent:["lime","sky","coral","lilac"],density:["compact"]};for(var k in o){var v=localStorage.getItem("exora-"+k);if(o[k].indexOf(v)>-1)document.documentElement.dataset[k]=v}}catch{}`;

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
