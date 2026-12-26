import { z } from "zod";

// Partial update rules shared by both database modes. A field that is absent is left
// as stored; an empty string removes an optional field; required fields cannot be removed.
export const profileFields = {
  firstName: 80, lastName: 80, email: 254, phone: 40, occupation: 120, address: 180, city: 100, state: 80, postalCode: 20,
} as const;
type ProfileField = keyof typeof profileFields;
const required: ProfileField[] = ["firstName", "lastName", "email"];

export type ProfileMerge = { profile: Record<string, unknown>; name: string } | { status: 400 | 409; error: string };

export function mergeProfile(stored: Record<string, unknown>, changes: Record<string, unknown>, account: { name: string; email: string }): ProfileMerge {
  const [first = "", ...rest] = account.name.trim().split(/\s+/);
  // A first save starts from the account's own name and address.
  const profile: Record<string, unknown> = { firstName: first, lastName: rest.join(" "), email: account.email, ...stored };
  for (const [key, maximum] of Object.entries(profileFields) as Array<[ProfileField, number]>) {
    if (!Object.hasOwn(changes, key)) continue;
    const value = changes[key];
    if (typeof value !== "string" || value.trim().length > maximum) return { status: 400, error: `Check the ${key} field.` };
    if (value.trim()) profile[key] = value.trim();
    else if (required.includes(key)) return { status: 400, error: "First name, last name, and a valid email are required." };
    else delete profile[key];
  }
  const email = String(profile.email ?? "");
  if (!profile.firstName || !profile.lastName || !z.string().email().safeParse(email).success) {
    return { status: 400, error: "First name, last name, and a valid email are required." };
  }
  if (email.toLowerCase() !== account.email.toLowerCase()) {
    return { status: 409, error: "Email changes require a separate verified account-email flow." };
  }
  return { profile: { ...profile, email: account.email }, name: `${profile.firstName} ${profile.lastName}` };
}
