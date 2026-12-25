import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Protaxfiler | Tax preparation made clear",
  description: "A secure tax filing and client management platform.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="h-full" data-scroll-behavior="smooth">
      <body className="min-h-full">{children}</body>
    </html>
  );
}
