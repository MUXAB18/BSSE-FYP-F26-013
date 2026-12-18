import type { Metadata } from "next";
import { Urbanist } from "next/font/google";
import "./globals.css";

const urbanist = Urbanist({ variable: "--font-urbanist", subsets: ["latin"] });
// Applies the saved theme and sidebar width before first paint. Light and full width are the defaults.
const THEME_SCRIPT = `try{if(localStorage.getItem("exora-theme")==="dark")document.documentElement.dataset.theme="dark";if(localStorage.getItem("exora-nav")==="mini")document.documentElement.dataset.nav="mini"}catch{}`;

export const metadata: Metadata = {
  title: { default: "Exora", template: "%s · Exora" },
  description: "Order tracking, automation and traceability for Sialkot exporters.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${urbanist.variable} h-full antialiased`} suppressHydrationWarning>
      <body className="min-h-full">
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        {children}
      </body>
    </html>
  );
}
