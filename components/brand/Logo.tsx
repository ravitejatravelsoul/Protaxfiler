import Image from "next/image";
import Link from "next/link";
import logo from "@/public/images/protaxfiler/logo-protaxfiler-trimmed.png";

/** The supplied wordmark. It is dark artwork, so it only ever sits on a light surface. */
export default function Logo({ className = "w-40", href = "/", eager = false }: { className?: string; href?: string; eager?: boolean }) {
  return (
    <Link href={href} className={`inline-block shrink-0 ${className}`}>
      <Image src={logo} alt="Protaxfiler" sizes="200px" loading={eager ? "eager" : "lazy"} className="h-auto w-full" />
    </Link>
  );
}
