import type { NextConfig } from "next";

// Without the sign-in keys every page of a deployed app answers 500, so a Vercel build stops here and the last good deployment stays up.
const missing = ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY"].filter((name) => !process.env[name]);
if (process.env.VERCEL && missing.length) throw new Error(`Set ${missing.join(" and ")} in the Vercel project's environment variables before deploying.`);

const nextConfig: NextConfig = {
  transpilePackages: ["@exora/shared"],
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
