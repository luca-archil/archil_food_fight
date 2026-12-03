import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Secrets live in the repo-root .env (git-ignored, never NEXT_PUBLIC_*): server-side only.
const rootEnv = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const RUN_FILES = ["../prompts/**/*", "../data/**/*", "../sandbox/bin/**/*"];

/** @type {import('next').NextConfig} */
export default {
  reactStrictMode: true,
  devIndicators: false,
  // The orchestrator code (../src: Archil SDK helpers, verdict math) is shared with the CLI.
  experimental: { externalDir: true },
  // The repo root (it holds ../src and its own lockfile), so production bundles trace the shared code correctly.
  outputFileTracingRoot: fileURLToPath(new URL("..", import.meta.url)),
  serverExternalPackages: ["disk"],
  // Files the orchestrator reads at run time (src/lib/assets.ts): bundle them with the routes that start runs.
  outputFileTracingIncludes: {
    "/api/matchups": RUN_FILES,
    "/api/matchups/[disk]/forks": RUN_FILES,
    // share cards read their fonts and the emblem from disk
    "/m/**": ["./src/og/fonts/**/*", "./public/brand/emblem-160.png"],
    "/api/card/**": ["./src/og/fonts/**/*", "./public/brand/emblem-160.png"],
  },
  webpack(config) {
    // ../src uses NodeNext-style "./x.js" imports of .ts files
    config.resolve.extensionAlias = { ".js": [".ts", ".tsx", ".js"] };
    return config;
  },
};
