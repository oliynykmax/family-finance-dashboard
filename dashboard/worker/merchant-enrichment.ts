import { z } from "zod";
import { GROUPS } from "../app/domain/categories.ts";

const merchant = z.string().regex(/^[\p{L}\p{M}][\p{L}\p{M}0-9 .&'’()_+/-]{1,199}$/u);
const domain = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);
const categories = new Set<string>(GROUPS.flatMap((group) => group.cats as ReadonlyArray<string>));
const icon = z
  .string()
  .max(5600)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/)
  .refine((value) => {
    try {
      const bytes = atob(value);
      if (!bytes.startsWith("\x89PNG\r\n\x1a\n") || bytes.slice(12, 16) !== "IHDR") return false;
      const dim = (at: number) =>
        bytes.charCodeAt(at) * 16777216 + bytes.charCodeAt(at + 1) * 65536 + bytes.charCodeAt(at + 2) * 256 + bytes.charCodeAt(at + 3);
      return dim(16) >= 1 && dim(16) <= 128 && dim(20) >= 1 && dim(20) <= 128;
    } catch {
      return false;
    }
  });
export const merchantLogoSchema = z.strictObject({
  merchant: z
    .string()
    .regex(/^[^\p{Cc}]{1,200}$/u)
    .describe("Exact merchant key from finance.transactions()"),
  icon: icon.describe("Raw base64 PNG (no data URL), at most 128 × 128 pixels and 5600 base64 characters"),
});
export type MerchantLogo = z.infer<typeof merchantLogoSchema>;
export function parseMerchantLogo(value: unknown) {
  const logo = merchantLogoSchema.safeParse(value);
  return logo.success ? logo.data : null;
}

const submission = z.strictObject({
  merchant,
  brand: z
    .string()
    .trim()
    .min(2)
    .max(100)
    .regex(/^[^\p{Cc}]+$/u),
  category: z.string().refine((value) => categories.has(value) && value !== "Other spending"),
  domain,
  icon: icon.optional(),
  evidence: z
    .string()
    .max(600)
    .refine((value) => {
      try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password;
      } catch {
        return false;
      }
    }),
});
const review = z.strictObject({ merchant });
export function parseMerchantCall(name: string, args: Record<string, unknown>) {
  if (name === "finance_list_unknown_merchants") {
    const parsed = z.strictObject({}).safeParse(args);
    return parsed.success ? { kind: "list" as const } : null;
  }
  if (name === "finance_enrich_merchant") {
    const parsed = submission.safeParse(args);
    return parsed.success ? { kind: "apply" as const, ...parsed.data } : null;
  }
  if (name === "finance_flag_merchant_review") {
    const parsed = review.safeParse(args);
    return parsed.success ? { kind: "review" as const, ...parsed.data } : null;
  }
  return undefined;
}
export type MerchantCall = NonNullable<ReturnType<typeof parseMerchantCall>>;
