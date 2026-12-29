const KEYWORD =
  /\b(?:one[- ]time|verification|security|confirmation|authentication|access|login|log[- ]in|sign[- ]in|pass)\s*(?:pass)?(?:code|pin|number)?\b|\b(?:code|otp|passcode|pin)\b/gi;
// 123456, 123 456, 123-456, G-123456 and AB12CD. Never part of a longer number, price or word.
const CANDIDATE =
  /(?<![\w£$€#/.,:@=-])(?:[A-Z]{1,3}-)?(?:\d{3}[ -]\d{3}|\d{4,8}|(?=[A-Z\d]*\d)(?=[A-Z\d]*[A-Z])[A-Z\d]{5,10})(?![\w%/@-]|[.,:]\d)/g;
/** How far from a word such as "code" the code itself may be. */
const NEAR = 160;

function codeIn(text: string): string | null {
  const keywords = [...text.matchAll(KEYWORD)].map(({ index, 0: word }) => ({
    start: index,
    end: index + word.length,
  }));
  let best: { readonly code: string; readonly distance: number } | null = null;
  for (const { 0: found, index } of text.matchAll(CANDIDATE)) {
    if (/^(?:19|20)\d\d$/.test(found)) continue;
    // A code usually follows its label, so one before it counts as further away.
    const distance = Math.min(
      ...keywords.map(({ start, end }) =>
        index >= end ? index - end : start - (index + found.length) + 40,
      ),
    );
    if (distance <= NEAR && (best === null || distance < best.distance))
      best = { code: found, distance };
  }
  if (best === null) return null;
  // "G-123456" is typed as 123456, and "123 456" without its gap.
  return best.code.replace(/^[A-Z]{1,3}-(?=\d+$)/, "").replaceAll(/[ -]/g, "");
}

/** The one-time code an email carries, or null. */
export const emailCode = (email: { readonly subject: string; readonly text: string }) =>
  codeIn(email.subject) ?? codeIn(email.text.slice(0, 20_000));
