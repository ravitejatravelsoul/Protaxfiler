import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import SiteFooter from "@/components/site/SiteFooter";
import SiteHeader from "@/components/site/SiteHeader";
import { publicNavigation } from "@/lib/demo-pages";
import referral from "@/public/images/protaxfiler/referral-friends.webp";

export const metadata: Metadata = { title: "Refer a friend | Protaxfiler" };

const steps = [
  ["Find your link", "Sign in and open Referrals to copy or share your personal link."],
  ["Your friend registers", "They create their own account using your link. They choose what to share with Protaxfiler."],
  ["The campaign condition is met", "Each campaign states what has to happen before a referral can qualify."],
  ["Review and credit", "A qualified referral is reviewed before any account credit is recorded."],
];

export default function ReferAFriendPage() {
  return (
    <div className="min-h-screen bg-white text-navy">
      <SiteHeader links={publicNavigation} current="/refer-a-friend" />
      <main>
        <section className="border-b border-navy/10 bg-ivory">
          <div className="shell grid items-center gap-10 py-12 lg:grid-cols-2 lg:py-16">
            <div>
              <p className="eyebrow">Referrals</p>
              <h1 className="mt-3 text-4xl font-semibold md:text-5xl">Know someone who needs a hand with tax season?</h1>
              <p className="mt-4 max-w-xl leading-7 text-slate-700">Share Protaxfiler with people you know. Rewards depend on a campaign the company has opened, and no reward amount is promised here.</p>
              <div className="mt-6 flex flex-wrap gap-3">
                <Link href="/login?next=%2Freferrals" className="btn btn-primary">Get my referral link</Link>
                <Link href="/register" className="btn btn-secondary">Create a demo account</Link>
              </div>
            </div>
            <Image src={referral} alt="Three friends looking at a phone together in a café" loading="eager" sizes="(min-width: 1024px) 560px, 100vw" placeholder="blur" className="h-auto w-full rounded-xl shadow-lift" />
          </div>
        </section>
        <section className="shell py-14">
          <h2 className="text-2xl font-semibold">How a referral works</h2>
          <ol className="mt-6 grid gap-x-8 md:grid-cols-4">
            {steps.map(([title, body], index) => (
              <li key={title} className="border-t-2 border-navy/80 py-5"><p className="text-sm font-extrabold text-brand-700">Step {index + 1}</p><h3 className="mt-1 font-extrabold">{title}</h3><p className="mt-2 text-sm leading-6 text-slate-700">{body}</p></li>
            ))}
          </ol>
          <h2 className="mt-12 text-2xl font-semibold">Conditions that always apply</h2>
          <ul className="mt-4 max-w-2xl list-disc space-y-2 pl-5 leading-7 text-slate-700">
            <li>You cannot refer yourself, and each person can be attributed only once.</li>
            <li>A referral does not qualify just by sharing a link.</li>
            <li>Account credit is not cash, a payment method or a tax credit, and it can be reversed.</li>
            <li>Your referred friend&apos;s filing, documents and messages are never shown to you.</li>
            <li>This is a local demo. Referral rewards are disabled in production.</li>
          </ul>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
