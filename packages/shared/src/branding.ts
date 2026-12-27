/**
 * The product's name and look, and the only place to change them. After an edit run
 * `node scripts/render-brand-assets.ts`, which writes the web manifest and icons from here.
 */
export const BRAND = {
  name: "BotDeck",
  shortName: "BotDeck",
  description: "Your own team of AI bots, on your own computer and subscriptions.",
  /** The no-break space keeps the web build from putting our name in place of theirs. */
  attribution: "An unofficial fork of T3\u00a0Code. Not affiliated with T3 Tools, Inc.",
  upstreamUrl: "https://github.com/pingdotgg/t3code",
  colors: {
    /** Icon plate, and the installed app's title bar and launch screen. */
    ink: "#12262b",
    backCard: "#3f7f86",
    frontCard: "#f6b24a",
  },
  repositoryUrl: "https://github.com/ark-services-account/botdeck",
  /** Push services are told who sends to them: a `mailto:` or `https:` address (RFC 8292). */
  pushContact: "https://github.com/ark-services-account/botdeck",
} as const;

/** Upstream's name as it stands in inherited source text, which the builds swap for ours. */
const UPSTREAM_NAME = "T3 Code";
/** "T3" on its own where it means this product. Not T3 Chat, T3 Connect or the T3 team, which are theirs. */
const UPSTREAM_SHORT_NAME =
  /\bT3(?= (?:threads?|[Ss]erver|home|desktop|process|system|operations|tools?|feedback|requests)\b)/g;
/** Services and people that stay T3's, so a sentence about them keeps the bare name. */
const UPSTREAM_OWN = /\bT3 (?:Chat|Connect|Tools|team)\b/;

/** Puts our name in inherited source text. For build steps, which leave the source as upstream wrote it. */
export function rebrandText(text: string): string {
  return text
    .replaceAll(UPSTREAM_NAME, BRAND.name)
    .replaceAll("T3%20Code", encodeURIComponent(BRAND.name))
    .replaceAll(UPSTREAM_SHORT_NAME, BRAND.name);
}

/** The same for a translation, where the words after "T3" are not English, so `english` decides. */
export function rebrandTranslation(text: string, english: string): string {
  const rebranded = text.replaceAll(/\bT3[ -]Code\b/g, BRAND.name);
  return UPSTREAM_OWN.test(english) ? rebranded : rebranded.replaceAll(/\bT3\b/g, BRAND.name);
}

/** Two cards of a deck, the front one looking back at you. Drawn in a 64 unit square. */
export const BRAND_MARK = {
  backCard: { x: 21, y: 11, width: 31, height: 34, rx: 8 },
  frontCard: { x: 12, y: 19, width: 35, height: 34, rx: 8 },
  eyes: [
    { x: 21, y: 31, width: 5, height: 9, rx: 2.5 },
    { x: 33, y: 31, width: 5, height: 9, rx: 2.5 },
  ],
} as const;

interface MarkRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rx: number;
}

const rect = ({ x, y, width, height, rx }: MarkRect, fill: string) =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${rx}" fill="${fill}"/>`;

/**
 * The mark as SVG. `plate` is the background: `rounded` for a tab or launcher icon, `full` where
 * the system cuts its own shape (iOS, Android), `none` on a page.
 */
export function brandMarkSvg(plate: "none" | "rounded" | "full" = "none"): string {
  const { ink, backCard, frontCard } = BRAND.colors;
  const background =
    plate === "none"
      ? ""
      : rect({ x: 0, y: 0, width: 64, height: 64, rx: plate === "full" ? 0 : 14 }, ink);
  // Android keeps only the middle 80% of a full-bleed icon.
  const scale = plate === "full" ? ' transform="translate(6.4 6.4) scale(.8)"' : "";
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">`,
    background,
    `<g${scale}>`,
    rect(BRAND_MARK.backCard, backCard),
    // The ink edge separates the cards on any background.
    `<rect x="10" y="17" width="39" height="38" rx="10" fill="${ink}"/>`,
    rect(BRAND_MARK.frontCard, frontCard),
    ...BRAND_MARK.eyes.map((eye) => rect(eye, ink)),
    `</g></svg>`,
  ].join("");
}

const roundedRect = ({ x, y, width, height, rx }: MarkRect) =>
  `M${x + rx},${y}h${width - 2 * rx}a${rx},${rx} 0 0 1 ${rx},${rx}v${height - 2 * rx}a${rx},${rx} 0 0 1 ${-rx},${rx}h${2 * rx - width}a${rx},${rx} 0 0 1 ${-rx},${-rx}v${2 * rx - height}a${rx},${rx} 0 0 1 ${rx},${-rx}z`;

/**
 * The mark in one colour, for icons the system tints. Fill it with the even-odd rule: the eyes are
 * holes. It covers 12,11 to 52,53 of the 64 unit square.
 */
export function brandMarkStencilPath(): string {
  return [
    // What shows of the back card: a strip above the front card and one down its right side.
    "M29,11h15a8,8 0 0 1 8,8v18a8,8 0 0 1 -3,6.24v-16.24a10,10 0 0 0 -10,-10h-17.75a8,8 0 0 1 7.75,-6z",
    roundedRect(BRAND_MARK.frontCard),
    ...BRAND_MARK.eyes.map(roundedRect),
  ].join("");
}
