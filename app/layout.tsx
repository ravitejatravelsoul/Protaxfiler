import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";

const manrope = localFont({ src: "../node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2", variable: "--font-manrope", weight: "200 800", display: "swap" });
const fraunces = localFont({ src: "../node_modules/@fontsource-variable/fraunces/files/fraunces-latin-wght-normal.woff2", variable: "--font-fraunces", weight: "100 900", display: "swap" });

export const metadata: Metadata = {
  title: "Protaxfiler | Local workflow preview",
  description: "Explore fictional customer, staff, and administrator tax-preparation workflows in a local demo. Not for real taxpayer data.",
  robots: {
    index: false,
    follow: false,
  },
};

export const viewport: Viewport = { themeColor: "#10243a" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`h-full ${manrope.variable} ${fraunces.variable}`} data-scroll-behavior="smooth">
      <body className="min-h-full">{children}</body>
    </html>
  );
}
