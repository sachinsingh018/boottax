import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["@luxorai/sandbox"],
  outputFileTracingIncludes: {
    // Brackets must be escaped: Next.js 16.5 matches these route keys as globs
    // (Turbopack parses `[id]` as a character class), so an unescaped key would
    // never match the literal `/api/og/[id]` route and the bundled TTF would be
    // missing from the serverless trace.
    "/api/og/\\[id\\]": ["./public/fonts/**"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
      },
    },
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "Content-Security-Policy",
            value:
              "frame-ancestors 'self' https://app.merryshipmas.com https://merryshipmas.com;",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
