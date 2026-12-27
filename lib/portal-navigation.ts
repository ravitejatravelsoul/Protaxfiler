import type { UserRole } from "@/lib/auth";
import { adminNavigation, customerNavigation, postgresOnlyPages, staffNavigation, type DemoLink } from "@/lib/demo-pages";

export type NavigationGroup = { title: string; links: DemoLink[] };

export const roleLabels: Record<UserRole, string> = {
  customer: "Customer", tax_preparer: "Tax preparer", tax_reviewer: "Tax reviewer",
  administrator: "Administrator", super_administrator: "Super administrator",
};

export const homeFor = (role: UserRole) => role === "customer" ? "/dashboard"
  : role === "tax_preparer" || role === "tax_reviewer" ? "/workspace" : "/admin";

/** Links shown to each role. Pages still enforce access on the server; this only decides what is offered. */
export function navigationFor(role: UserRole, postgres: boolean): NavigationGroup[] {
  const available = (links: DemoLink[]) => links.filter((item) => postgres || !postgresOnlyPages.includes(item.href.slice(1)));
  const pick = (links: DemoLink[], hrefs: string[]) => available(hrefs.flatMap((href) => links.filter((item) => item.href === href)));
  if (role === "customer") return [
    { title: "Your filing", links: pick(customerNavigation, ["/dashboard", "/filings", "/documents", "/messages"]) },
    { title: "Account", links: pick(customerNavigation, ["/profile", "/payments", "/referrals", "/account-settings", "/help"]) },
  ];
  if (role === "tax_preparer" || role === "tax_reviewer") return [{ title: "Work", links: available(staffNavigation) }];
  return [
    { title: "Business", links: pick(adminNavigation, ["/admin", "/reports", "/customers", "/leads", "/support", "/billing", "/referral-admin"]) },
    { title: "Filing work", links: pick(staffNavigation, ["/workspace", "/queue"]) },
    { title: "Administration", links: pick(adminNavigation, ["/staff", "/mfa-recovery", "/operations", "/audit", "/content", "/notifications"]) },
  ];
}
