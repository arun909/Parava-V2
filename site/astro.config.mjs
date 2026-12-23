import sitemap from "@astrojs/sitemap";
import svelte from "@astrojs/svelte";
import { defineConfig, fontProviders } from "astro/config";

// Static output for Cloudflare Pages; Svelte is used only for islands.
export default defineConfig({
  site: "https://parava.live",
  output: "static",
  // The sitemap leaves out the design pages under /wireframe/, which are not deployed.
  integrations: [svelte(), sitemap({ filter: (page) => !page.includes("/wireframe/") })],
  // Fonts (docs/Parava — Typography.md), self-hosted at build time; nothing is fetched
  // from a font CDN at runtime. Anek is a static cut made by fonts/cut-anek.py.
  fonts: [
    {
      provider: fontProviders.fontsource(),
      name: "Atkinson Hyperlegible Next",
      cssVariable: "--font-text",
      weights: [400, 600],
      styles: ["normal", "italic"],
      subsets: ["latin", "latin-ext"],
      fallbacks: ["system-ui", "sans-serif"],
    },
    {
      provider: fontProviders.local(),
      name: "Anek Latin",
      cssVariable: "--font-display",
      fallbacks: ["system-ui", "sans-serif"],
      options: {
        variants: [
          { src: ["./src/assets/fonts/anek-latin-650-w87.woff2"], weight: 650, style: "normal" },
        ],
      },
    },
  ],
  // Hide Astro's floating dev toolbar (settings, inspect, audit) during `astro dev`.
  devToolbar: { enabled: false },
  // src/components/react is kept for a future React app and React is not installed; keep
  // Vite's dependency scan out of it so `astro dev` doesn't fail to resolve react.
  vite: {
    optimizeDeps: { entries: ["!src/components/react/**"] },
    // In development the Worker (wrangler dev, started by ./parava) answers /api/…, e.g. a
    // bird's recent sightings; in production a Worker route on the site's domain will.
    server: { proxy: { "/api": "http://localhost:8787" } },
  },
  // Old routes from the first skeleton. The map, calendar and places index are now the
  // Migration page; the watchlist is parked until saved lists come back.
  redirects: {
    "/map": "/migration/",
    "/calendar": "/migration/",
    "/places": "/migration/",
    "/watchlist": "/",
  },
});
