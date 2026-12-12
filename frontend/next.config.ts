import type {
  NextConfig,
} from "next";

const mobile = process.env.NEXEASE_MOBILE === "true";
const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || "").replace(/\/+$/, "");

// The web app reaches an API on another site through its own address (/nx-api), so the
// backend's session and CSRF cookies are first-party. Safari and every iPhone browser
// block them otherwise, and sign-in fails with a CSRF error. The phone apps call the API directly.
const proxied = !mobile && /^https?:\/\//i.test(apiBase) && process.env.NEXEASE_API_PROXY !== "off";
const API_PROXY_PATH = "/nx-api";

const nextConfig: NextConfig = {
  ...(mobile ? { output: "export" as const, trailingSlash: true, images: { unoptimized: true } } : {}),
  env: {
    NEXT_PUBLIC_API_PROXY: proxied ? API_PROXY_PATH : "",
  },
  ...(proxied ? {
    async rewrites() {
      // The client drops the trailing slash (Next would redirect it away); every API route ends in one.
      return [{ source: `${API_PROXY_PATH}/:path*`, destination: `${apiBase}/:path*/` }];
    },
    // AI requests, imports and exports can take longer than the 30 second default.
    experimental: { proxyTimeout: 300_000 },
  } : {}),
  allowedDevOrigins: [
    "127.0.0.1",
    "localhost",
    "172.20.10.7",
  ],
};

export default nextConfig;
