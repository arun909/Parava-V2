/** Primary navigation for the header. */
export interface NavItem {
  href: string;
  label: string;
}

/**
 * Four sections. The Parava wordmark in the header is the link home. Place pages are reached
 * from the Migration map, not the nav; the old /map/, /calendar/, /places/ and
 * /watchlist/ routes redirect (astro.config.mjs).
 */
export const primaryNav: NavItem[] = [
  { href: "/species/", label: "Species" },
  { href: "/migration/", label: "Migration" },
  { href: "/districts/", label: "Districts" },
  { href: "/about/", label: "About" },
];

/** True when `href` is the current page or a parent section of it. */
export function isActive(href: string, pathname: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname.startsWith(href);
}

/** The team's email, shown in "Connect with us". */
export const contactEmail = "liveparava@gmail.com";

/**
 * Ways to reach Parava ("Connect with us"), on the About page and in the footer. Add more here as they open.
 * `icon` is the inside of a 24×24 outline SVG, drawn with its stroke; `colours`, if given, colour that
 * stroke as a gradient from bottom-left to top-right (otherwise it takes the text colour).
 */
export const socials = [
  {
    name: "Instagram",
    handle: "@parava.live",
    href: "https://www.instagram.com/parava.live/",
    icon: '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="0.4"/>',
    colours: ["#feda75", "#fa7e1e", "#d62976", "#962fbf", "#4f5bd5"],
  },
  {
    name: "Email",
    handle: contactEmail,
    // Opens Gmail compose in a new tab: mailto: relies on a desktop mail app, which many visitors lack or have broken.
    href: `https://mail.google.com/mail/?view=cm&fs=1&to=${contactEmail}`,
    icon: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 6.5 8.5 6.5 8.5-6.5"/>',
    colours: ["#4285f4", "#34a853", "#fbbc04", "#ea4335"],
  },
] as { name: string; handle: string; href: string; icon: string; colours?: string[] }[];

/** The Buy me a coffee page, shown as a yellow button under "Connect with us" (CoffeeButton.astro). */
export const coffeeLink = "https://buymeacoffee.com/arun909";
