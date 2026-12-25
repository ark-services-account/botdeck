import { BRAND, BRAND_MARK } from "@t3tools/shared/branding";
import type { SVGProps } from "react";

import { cn } from "~/lib/utils";

const { backCard, frontCard, eyes } = BRAND_MARK;

/** The product's mark in its own colours. */
export function BrandMark(props: SVGProps<SVGSVGElement>) {
  const { colors } = BRAND;
  return (
    <svg {...props} viewBox="8 9 46 46" xmlns="http://www.w3.org/2000/svg">
      <rect {...backCard} fill={colors.backCard} />
      <rect x="10" y="17" width="39" height="38" rx="10" fill={colors.ink} />
      <rect {...frontCard} fill={colors.frontCard} />
      {eyes.map((eye) => (
        <rect key={eye.x} {...eye} fill={colors.ink} />
      ))}
    </svg>
  );
}

/** The mark as a line icon in the current text colour. */
export function BrandGlyph(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      {...props}
      viewBox="8 9 46 46"
      fill="none"
      stroke="currentColor"
      strokeWidth="4"
      strokeLinecap="round"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M23 13h20a7 7 0 0 1 7 7v18" />
      <rect x="12" y="20" width="31" height="31" rx="7" />
      <path d="M22.5 33v5M32.5 33v5" />
    </svg>
  );
}

/** The mark and the name side by side. Size it with a text size. */
export function BrandLockup({ className }: { readonly className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 tracking-tight", className)}>
      <BrandMark className="size-[1.35em] shrink-0" aria-hidden />
      <span className="truncate">{BRAND.name}</span>
    </span>
  );
}
