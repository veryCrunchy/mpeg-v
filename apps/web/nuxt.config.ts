export default defineNuxtConfig({
  srcDir: ".",
  devtools: { enabled: false },
  typescript: { tsConfig: { exclude: ["../public/vendor/**"] } },
  routeRules: {
    "/vendor/**": {
      headers: { "Cache-Control": "public, max-age=31536000, immutable" },
    },
  },
  css: ["~/assets/css/main.css", "~/assets/css/together.css", "~/assets/css/trim.css", "~/assets/css/account.css", "~/assets/css/progress.css", "~/assets/css/text.css", "~/assets/css/song.css", "~/assets/css/share.css", "~/assets/css/admin.css"],
  // Shared rooms are relayed over a WebSocket by this server.
  nitro: { experimental: { websocket: true } },
  runtimeConfig: {
    discordClientSecret: "",
    discordBotToken: "",
    sessionSecret: "",
    conversionUrl: "",
    conversionToken: "",
    preferencesUrl: "",
    preferencesToken: "",
    // Discord account IDs that may open the admin workspace, separated by commas.
    adminIds: "",
    public: { discordClientId: "", discordInstallUrl: "", siteUrl: "https://mpeg-v.com" },
  },
  app: {
    head: {
      htmlAttrs: { lang: "en" },
      title: "MPEG-V | Make your files fit",
      meta: [
        {
          name: "description",
          content:
            "Convert media, render and split PDFs, extract archives, transform text and check files on your device. No account or conversion upload required.",
        },
        { name: "theme-color", content: "#171919" },
        { property: "og:type", content: "website" },
        { property: "og:site_name", content: "MPEG-V" },
        { property: "og:title", content: "MPEG-V | Make your files fit" },
        {
          property: "og:description",
          content:
            "A growing file toolbox for the web and Discord. Convert on your device, no account needed.",
        },
        { property: "og:image", content: "https://mpeg-v.com/og.png" },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { name: "twitter:card", content: "summary_large_image" },
      ],
      link: [
        { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
        { rel: "icon", sizes: "any", href: "/favicon.ico" },
        { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      ],
    },
  },
  compatibilityDate: "2025-01-01",
});
