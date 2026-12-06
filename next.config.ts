import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactCompiler: true,
  // the dev badge sits on top of the sidebar's sign-out button
  devIndicators: false,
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
