const BRANDS: ReadonlyArray<readonly [string, RegExp]> = [
  ["Visa", /^4/],
  ["Mastercard", /^(?:5[1-5]|2(?:22[1-9]|2[3-9]|[3-6]|7[01]|720))/],
  ["American Express", /^3[47]/],
  ["Discover", /^6(?:011|5|4[4-9])/],
  ["Maestro", /^(?:5[06789]|6)/],
];

export const cardBrand = (number: string) =>
  BRANDS.find(([, pattern]) => pattern.test(number))?.[0] ?? "Card";

/** The digits of a card number, or null when it has a slip in it (the Luhn check). */
export function cardDigits(text: string): string | null {
  const digits = text.replaceAll(/[\s-]/g, "");
  if (!/^\d{12,19}$/.test(digits)) return null;
  const sum = [...digits].toReversed().reduce((total, digit, index) => {
    const value = Number(digit) * (index % 2 === 1 ? 2 : 1);
    return total + (value > 9 ? value - 9 : value);
  }, 0);
  return sum % 10 === 0 ? digits : null;
}
