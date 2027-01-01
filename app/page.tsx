import Image from "next/image";
import Link from "next/link";
import { connection } from "next/server";
import { ArrowRight, Bell, CalendarCheck, Check, ClipboardList, FileText, FolderLock, Info, MessageSquareText, ShieldCheck, UploadCloud, UsersRound } from "lucide-react";
import Journey from "@/components/site/Journey";
import RefundShowcase from "@/components/site/RefundShowcase";
import SiteFooter from "@/components/site/SiteFooter";
import SiteHeader from "@/components/site/SiteHeader";
import consultation from "@/public/images/protaxfiler/consultation.webp";
import hero from "@/public/images/protaxfiler/hero-tax-confidence.webp";
import referral from "@/public/images/protaxfiler/referral-friends.webp";
import business from "@/public/images/protaxfiler/service-business.webp";
import individual from "@/public/images/protaxfiler/service-individual.webp";
import international from "@/public/images/protaxfiler/service-international.webp";
import { publicPreviewEnabled } from "@/lib/deployment.mjs";

export const instant = false;

const navigation = [
  { label: "About", href: "/about" },
  { label: "Services", href: "#services" },
  { label: "How it works", href: "#process" },
  { label: "Checklist", href: "/checklist" },
  { label: "FAQ", href: "#faq" },
  { label: "Contact", href: "/contact" },
];

const benefits = [
  { icon: FolderLock, title: "One place per tax year", body: "Documents, answers and messages stay with the filing they belong to." },
  { icon: ClipboardList, title: "Know what is outstanding", body: "Requests from your preparer appear as a short list of things to do." },
  { icon: UsersRound, title: "A second pair of eyes", body: "A separate reviewer checks each prepared return before you see it." },
  { icon: Bell, title: "Updates without email", body: "In-app notifications keep sensitive details inside your account." },
];

// Sample service descriptions; offerings and pricing still need the company's confirmation.
const services = [
  { image: individual, alt: "A person reviewing tax paperwork at home", label: "Individual", title: "Individuals and families",
    body: "Household and dependent details, W-2 and 1099 forms, education and mortgage statements, organized for professional review.", action: "Start an individual file", href: "/register" },
  { image: business, alt: "A small business owner working through records", label: "Business", title: "Self-employed and small business",
    body: "Collect income and expense records and answer questions that apply to independent work, alongside your supporting documents.", action: "Start a business file", href: "/register" },
  { image: international, alt: "People discussing documents for an international tax situation", label: "International", title: "Students, visa holders and foreign income",
    body: "Cross-border situations are not yet a confirmed service. Ask in a consultation whether yours can be supported before relying on it.", action: "Ask about availability", href: "/contact" },
];

const documents = [
  { title: "Income", items: ["W-2 and 1099 forms", "Unemployment statements", "Retirement forms", "Self-employment records"] },
  { title: "Deductions and credits", items: ["Education statements", "Mortgage interest", "Charitable contributions", "Eligible expense receipts"] },
  { title: "Household", items: ["Dependent details", "Prior-year return", "Identity documents, only if requested"] },
  { title: "Special situations", items: ["Rental property", "Investments", "Foreign income", "Business records"] },
];

const questions = [
  ["Can I upload a document?", "This local preview accepts only synthetic PDF, JPEG or PNG files up to 10 MiB, and releases them only after the configured scanner reports them clean. Uploads are disabled in production."],
  ["Can I save my filing and return later?", "Yes. Profiles, tax-year applications, questionnaires, household details and status history are saved in the local database."],
  ["Does this prepare or file my return?", "No. Tax calculation, e-file authorization, payment processing and transmission to a tax authority are not connected."],
  ["Can I enter real tax information?", "No. Use fictional data only. The preview is not approved for real taxpayer information or production use."],
];

export default async function Home() {
  await connection();
  if (!publicPreviewEnabled()) {
    return (
      <main className="grid min-h-screen place-items-center bg-ivory px-6 text-center text-navy">
        <div>
          <p className="text-sm font-semibold uppercase tracking-[0.2em] text-brand-700">Protaxfiler</p>
          <h1 className="mt-4 text-3xl font-semibold">Online services are not currently available.</h1>
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-white text-navy">
      <SiteHeader links={navigation} />
      <main>
        <p className="border-b border-teal/20 bg-mint">
          <span className="shell flex items-center justify-center gap-2 py-2 text-center text-xs font-semibold text-brand-900 sm:text-sm">
            <Info size={15} className="shrink-0" aria-hidden="true" /> Demo preview: use fictional information only. No tax is calculated and no return is filed or sent to the IRS.
          </span>
        </p>

        <section className="overflow-hidden bg-ivory">
          <div className="shell grid items-center gap-12 py-12 lg:grid-cols-[0.92fr_1.08fr] lg:py-14 lg:py-20">
            <div>
              <p className="eyebrow">Professional tax preparation, organized</p>
              <h1 className="mt-5 text-[2.6rem] font-semibold leading-[1.02] text-navy sm:text-6xl xl:text-[4.4rem]">Make tax season <em className="text-brand-600">work for you.</em></h1>
              <p className="display mt-5 text-2xl text-navy sm:text-3xl">A clearer path from documents to review.</p>
              <p className="mt-5 max-w-xl text-lg leading-8 text-slate-700">Gather your documents, answer guided questions and have a tax professional prepare your return, with an independent review before you see it.</p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link href="/register" className="btn btn-primary">Start my tax journey <ArrowRight size={18} aria-hidden="true" /></Link>
                <Link href="/contact" className="btn btn-secondary">Request a consultation</Link>
              </div>
              <p className="mt-4 text-sm text-slate-600">Consultation requests are saved in this demo; no appointment is booked and no message is sent.</p>
            </div>

            <div className="relative">
              <Image src={hero} alt="Two people smiling as they review a document together at a desk with a laptop and calculator" loading="eager" fetchPriority="high" placeholder="blur"
                sizes="(min-width: 1024px) 640px, 100vw" className="h-auto w-full rounded-2xl shadow-lift" />
              <div className="relative z-10 mx-auto mt-8 max-w-sm lg:-ml-10 lg:-mt-16 lg:mr-auto">
                <RefundShowcase />
              </div>
            </div>
          </div>
        </section>

        <section aria-labelledby="benefits-title" className="bg-navy text-white">
          <div className="shell py-12">
            <h2 id="benefits-title" className="sr-only">What you get</h2>
            <ul className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
              {benefits.map(({ icon: Icon, title, body }) => (
                <li key={title} className="border-l-2 border-teal pl-5">
                  <Icon size={24} className="text-brand-300" aria-hidden="true" />
                  <h3 className="mt-3 font-extrabold">{title}</h3>
                  <p className="mt-1.5 text-sm leading-6 text-slate-200">{body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="services" className="shell scroll-mt-24 py-14 lg:py-20">
          <div className="max-w-2xl">
            <p className="eyebrow">Services</p>
            <h2 className="display mt-3 text-4xl font-semibold text-navy md:text-5xl">Start from your situation.</h2>
            <p className="mt-4 text-slate-700">Sample service areas for this preview. Offerings and pricing are subject to the company&apos;s confirmation.</p>
          </div>
          <div className="mt-12 space-y-16">
            {services.map((service, index) => (
              <article key={service.label} className="grid items-center gap-8 md:grid-cols-12">
                <div className={`md:col-span-7 ${index % 2 ? "md:order-2" : ""}`}>
                  <Image src={service.image} alt={service.alt} sizes="(min-width: 768px) 700px, 100vw" placeholder="blur" className="h-auto w-full rounded-xl" />
                </div>
                <div className="md:col-span-5">
                  <p className="eyebrow">{service.label}</p>
                  <h3 className="display mt-3 text-3xl font-semibold text-navy">{service.title}</h3>
                  <p className="mt-4 leading-7 text-slate-700">{service.body}</p>
                  <Link href={service.href} className="mt-6 inline-flex items-center gap-2 border-b-2 border-teal pb-1 font-extrabold text-navy hover:text-brand-700">{service.action} <ArrowRight size={17} aria-hidden="true" /></Link>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section id="process" className="scroll-mt-24 bg-ivory py-14 lg:py-20">
          <div className="shell">
            <p className="eyebrow">Your filing journey</p>
            <h2 className="display mt-3 max-w-xl text-4xl font-semibold text-navy md:text-5xl">Four steps, always visible.</h2>
            <Journey />
            <Link href="/how-it-works" className="mt-10 inline-flex items-center gap-2 font-extrabold text-brand-700 hover:underline">See how each step works <ArrowRight size={17} aria-hidden="true" /></Link>
          </div>
        </section>

        <section className="shell grid items-center gap-12 py-14 lg:py-20 lg:grid-cols-[0.8fr_1.2fr]">
          <div>
            <p className="eyebrow">Customer portal</p>
            <h2 className="display mt-3 text-4xl font-semibold text-navy">Your filing at a glance.</h2>
            <p className="mt-4 leading-7 text-slate-700">Progress, requests and messages sit on one screen, so the next action is never buried in an inbox.</p>
            <Link href="/login" className="btn btn-secondary mt-7">Open the demo portal</Link>
          </div>
          <figure>
            <div className="overflow-hidden rounded-xl border border-navy/10 bg-white shadow-lift" role="img" aria-label="Illustration of the customer portal showing filing progress, document status and a message">
              <div className="flex items-center justify-between bg-navy px-5 py-3 text-sm font-bold text-white"><span>Customer portal</span><span className="text-brand-200">2025 tax year</span></div>
              <div className="grid gap-px bg-navy/10 sm:grid-cols-[1.4fr_1fr]">
                <div className="bg-white p-5">
                  <p className="text-sm font-extrabold text-navy">Tax filing progress</p>
                  <div className="mt-3 h-2 rounded-full bg-mint"><div className="h-full w-3/4 rounded-full bg-brand-600" /></div>
                  <ul className="mt-5 space-y-3 text-sm text-slate-700">
                    <li className="flex items-center gap-2"><Check size={16} className="text-brand-600" /> Profile and questionnaire saved</li>
                    <li className="flex items-center gap-2"><Check size={16} className="text-brand-600" /> W-2 received and reviewed</li>
                    <li className="flex items-center gap-2"><UploadCloud size={16} className="text-amber-700" /> 1099-INT requested by preparer</li>
                    <li className="flex items-center gap-2"><FileText size={16} className="text-slate-500" /> Prepared return not ready yet</li>
                  </ul>
                </div>
                <div className="bg-ivory p-5 text-sm">
                  <p className="flex items-center gap-2 font-extrabold text-navy"><MessageSquareText size={16} /> Secure message</p>
                  <p className="mt-3 rounded-lg bg-white p-3 leading-6 text-slate-700">“Could you upload your interest statement when you have it?”</p>
                  <p className="mt-4 flex items-center gap-2 font-extrabold text-navy"><ShieldCheck size={16} /> Authenticator on</p>
                </div>
              </div>
            </div>
            <figcaption className="mt-3 text-xs text-slate-600">Illustrative preview with fictional content.</figcaption>
          </figure>
        </section>

        <section className="border-y border-navy/10 bg-mint/50 py-14 lg:py-20">
          <div className="shell">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div><p className="eyebrow">Document checklist</p><h2 className="display mt-3 text-4xl font-semibold text-navy">What you may need.</h2></div>
              <Link href="/checklist" className="btn btn-secondary">Open the full checklist</Link>
            </div>
            <div className="mt-10 grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
              {documents.map((group) => (
                <div key={group.title} className="border-t-2 border-navy pt-4">
                  <h3 className="font-extrabold text-navy">{group.title}</h3>
                  <ul className="mt-3 space-y-2 text-sm text-slate-700">
                    {group.items.map((item) => <li key={item} className="flex gap-2"><Check size={16} className="mt-0.5 shrink-0 text-brand-600" aria-hidden="true" />{item}</li>)}
                  </ul>
                </div>
              ))}
            </div>
            <p className="mt-8 text-sm text-slate-600">General information only. Your preparer confirms what applies to you.</p>
          </div>
        </section>

        <section className="shell grid items-center gap-10 py-14 lg:py-20 lg:grid-cols-2">
          <Image src={consultation} alt="A tax professional talking through documents with a client" sizes="(min-width: 1024px) 600px, 100vw" placeholder="blur" className="h-auto w-full rounded-xl" />
          <div>
            <p className="eyebrow">Professional consultation</p>
            <h2 className="display mt-3 text-4xl font-semibold text-navy">Bring your questions to a person.</h2>
            <p className="mt-4 leading-7 text-slate-700">Tell us what changed this year: a new job, a move, a dependent, freelance income. A consultation request records your topic for follow-up.</p>
            <Link href="/contact" className="btn btn-primary mt-7"><CalendarCheck size={18} aria-hidden="true" /> Request a consultation</Link>
            <p className="mt-3 text-sm text-slate-600">Demo only: nothing is scheduled or emailed.</p>
          </div>
        </section>

        <section className="bg-ivory py-14 lg:py-20">
          <div className="shell grid items-center gap-10 lg:grid-cols-[1fr_1.15fr]">
            <div>
              <p className="eyebrow">Refer a friend</p>
              <h2 className="display mt-3 text-4xl font-semibold text-navy">Know someone facing tax season?</h2>
              <p className="mt-4 leading-7 text-slate-700">Your account has a personal referral code and shows who signed up with it. Credit applies only if the company enables a campaign; no reward is promised.</p>
              <Link href="/referrals" className="btn btn-secondary mt-7">Find your referral code</Link>
              <Link href="/refer-a-friend" className="ml-4 mt-6 inline-block text-sm font-extrabold text-brand-700 underline">How referrals work</Link>
            </div>
            <Image src={referral} alt="Three friends looking at a phone together in a café" sizes="(min-width: 1024px) 640px, 100vw" placeholder="blur" className="h-auto w-full rounded-xl" />
          </div>
        </section>

        <section id="faq" className="shell grid scroll-mt-24 gap-12 py-14 lg:py-20 lg:grid-cols-[0.75fr_1.25fr]">
          <div>
            <p className="eyebrow">Resources and FAQ</p>
            <h2 className="display mt-3 text-4xl font-semibold text-navy">Read before you begin.</h2>
            <ul className="mt-8 divide-y divide-navy/10 border-y border-navy/10">
              {[["Document checklist", "/checklist"], ["How the process works", "/how-it-works"], ["Security information", "/security"], ["All questions", "/faq"]].map(([label, href]) => (
                <li key={href}><Link href={href} className="flex items-center justify-between py-3 font-bold text-navy hover:text-brand-700">{label}<ArrowRight size={17} aria-hidden="true" /></Link></li>
              ))}
            </ul>
          </div>
          <div className="divide-y divide-navy/15 border-y border-navy/15">
            {questions.map(([question, answer]) => (
              <details key={question} className="group py-5">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-lg font-bold text-navy">{question}<span aria-hidden="true" className="text-2xl text-brand-600 transition-transform group-open:rotate-45">+</span></summary>
                <p className="mt-3 max-w-2xl leading-7 text-slate-700">{answer}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="bg-navy text-white">
          <div className="shell flex flex-col items-start justify-between gap-8 py-16 lg:flex-row lg:items-center">
            <div>
              <h2 className="display text-4xl font-semibold">Ready when you are.</h2>
              <p className="mt-3 max-w-xl text-slate-200">Talk through your situation, or open a demo account with fictional details.</p>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row">
              <Link href="/contact" className="btn bg-white text-navy hover:bg-mint">Request a consultation</Link>
              <Link href="/register" className="btn border border-white/50 text-white hover:border-white hover:bg-white/10">Create a demo account</Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
