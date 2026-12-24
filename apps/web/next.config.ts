import type { NextConfig } from "next";

// Without the sign-in keys every page of a deployed app answers 500, so a Vercel build stops here and the last good deployment stays up.
const missing = ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY"].filter((name) => !process.env[name]);
if (process.env.VERCEL && missing.length) throw new Error(`Set ${missing.join(" and ")} in the Vercel project's environment variables before deploying.`);

const nextConfig: NextConfig = {
  // The API and the workers are built into this app (see src/lib/server/api.ts).
  transpilePackages: ["@exora/shared", "@exora/db", "@exora/domain", "@exora/workflow", "@exora/api", "@exora/worker"],
  serverExternalPackages: ["@nestjs/common", "@nestjs/core", "@nestjs/platform-fastify", "fastify", "@node-rs/argon2", "pg", "@prisma/client", "@prisma/adapter-pg", "ws", "nodemailer"],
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
