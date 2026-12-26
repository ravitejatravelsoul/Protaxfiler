import Image, { type StaticImageData } from "next/image";
import DynamicYear from "@/components/DynamicYear";
import Logo from "@/components/brand/Logo";

/** Shared layout for sign-in, registration, recovery, invitation and MFA screens. */
export default function AuthShell({ image, alt, headline, blurb, wide = false, actions, children }: {
  image: StaticImageData; alt: string; headline: string; blurb: string; wide?: boolean; actions?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <main className="grid min-h-screen bg-white lg:grid-cols-[1fr_1.05fr]">
      <aside className="hidden flex-col justify-center gap-8 border-r border-navy/10 bg-ivory px-10 py-12 lg:flex xl:px-16">
        <Image src={image} alt={alt} sizes="(min-width: 1024px) 48vw, 1px" placeholder="blur" className="h-auto w-full rounded-2xl shadow-lift" />
        <div>
          <p className="display text-3xl font-semibold leading-tight text-navy xl:text-4xl">{headline}</p>
          <p className="mt-4 max-w-md leading-7 text-slate-700">{blurb}</p>
        </div>
      </aside>
      <div className="flex min-w-0 flex-col px-5 py-8 sm:px-10">
        <div className="flex items-center justify-between gap-4">
          <Logo className="w-40" eager />
          {actions}
        </div>
        <div className={`mx-auto flex w-full flex-1 flex-col justify-center py-10 ${wide ? "max-w-2xl" : "max-w-md"}`}>{children}</div>
        <footer className="border-t border-navy/10 pt-4 text-center text-xs leading-5 text-slate-600">
          <p>© <DynamicYear /> Protaxfiler · Local demo</p>
          <p>CEO: Boddu Naga Malleswara Rao</p>
          <p>Developer: Raviteja Vemulapelli</p>
        </footer>
      </div>
    </main>
  );
}
