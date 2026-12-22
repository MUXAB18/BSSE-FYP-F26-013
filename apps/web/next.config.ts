import type { NextConfig } from "next";

/**
 * The automation module talks to the Exora API. The browser calls /exora-api/... on this origin and Next forwards it, so the API
 * needs no CORS rules and its address stays out of the client bundle. Set EXORA_API_URL where the API is not on this machine.
 */
const API_URL = process.env.EXORA_API_URL ?? "http://127.0.0.1:4000";

const nextConfig: NextConfig = {
  transpilePackages: ["@exora/shared"],
  async rewrites() {
    return [{ source: "/exora-api/:path*", destination: `${API_URL}/:path*` }];
  },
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
