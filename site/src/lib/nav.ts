/** Primary navigation for the header. */
export interface NavItem {
  href: string;
  label: string;
}

/**
 * Three sections. The Parava wordmark in the header is the link home. Place pages are reached
 * from the Migration map, not the nav; the old /map/, /calendar/, /places/ and
 * /watchlist/ routes redirect (astro.config.mjs).
 */
export const primaryNav: NavItem[] = [
  { href: "/species/", label: "Species" },
  { href: "/migration/", label: "Migration" },
  { href: "/about/", label: "About" },
];

/** True when `href` is the current page or a parent section of it. */
export function isActive(href: string, pathname: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname.startsWith(href);
}
