import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextFetchEvent, NextRequest, NextResponse } from "next/server";

const isPublicRoute = createRouteMatcher([
  "/api/telegram(.*)",
  "/api/cron(.*)", // dilindungi CRON_SECRET di dalam route
]);

const clerkHandler = clerkMiddleware(async (auth, req) => {
  if (isPublicRoute(req)) {
    return;
  }
});

// PWA: sesi 1 tahun, website: 1 bulan. Cookie ditulis ulang karena Clerk
// tidak punya setting lifetime per-device.
const SESSION_COOKIES = ["__session", "__client", "__client_uat"];
const PWA_MAX_AGE = 365 * 24 * 60 * 60;
const WEB_MAX_AGE = 30 * 24 * 60 * 60;

// Tanpa getSetCookie, header set-cookie gabungan tidak bisa dipecah dengan aman
// (Expires mengandung koma). Biarkan cookie Clerk apa adanya daripada merusak sesi.
function getSetCookies(headers: Headers): string[] | null {
  const h = headers as Headers & { getSetCookie?: () => string[] };
  return typeof h.getSetCookie === "function" ? h.getSetCookie() : null;
}

function applySessionLifetime(res: NextResponse, req: NextRequest) {
  const cookies = getSetCookies(res.headers);
  if (!cookies || !cookies.length) return;

  const isPwa = req.cookies.get("budgetly_pwa")?.value === "1";
  const maxAge = isPwa ? PWA_MAX_AGE : WEB_MAX_AGE;

  res.headers.delete("set-cookie");
  for (const cookie of cookies) {
    const name = cookie.split("=")[0].trim();
    if (!SESSION_COOKIES.some((c) => name === c || name.startsWith(`${c}_`))) {
      res.headers.append("set-cookie", cookie);
      continue;
    }
    const rewritten = cookie
      .replace(/;\s*max-age=\d+/i, "")
      .replace(/;\s*expires=[^;]+/i, "");
    res.headers.append("set-cookie", `${rewritten}; Max-Age=${maxAge}`);
  }
}

export default async function middleware(req: NextRequest, event: NextFetchEvent) {
  const res = await clerkHandler(req, event);
  applySessionLifetime(res as NextResponse, req);
  return res;
}

export const config = {
  matcher: [
    // Skip Next.js internals and static files
    "/((?!_next|.*\\..*).*)",
    // Protect API routes
    "/(api|trpc)(.*)",
  ],
};
