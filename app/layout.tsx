import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Protaxfiler | Local workflow preview",
  description: "Explore fictional customer, staff, and administrator tax-preparation workflows in a local demo. Not for real taxpayer data.",
  robots: {
    index: false,
    follow: false,
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="h-full" data-scroll-behavior="smooth">
      <body className="min-h-full">{children}</body>
    </html>
  );
}
