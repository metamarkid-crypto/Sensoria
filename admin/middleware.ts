import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIES } from "@/lib/sessionConstants";

/**
 * Front-door gate for /admin and /partner.
 *
 * The middleware runs on the Edge and therefore never touches Postgres: it
 * only checks that a session COOKIE exists. The real verdict — is that token
 * still a live `dashboard_sessions` row, is the email still on the allowlist,
 * does a temporary password still need changing — happens server-side in
 * requireAdmin() / requirePartner() (lib/auth.ts, lib/agencyAuth.ts).
 *
 * The two panels use two different cookies, so a partner session cannot even
 * reach the admin gate and vice versa.
 *
 * The query flags below are how the server gate explains a bounce the
 * middleware cannot see (expired token, removed allowlist row, forced
 * password change): without them the middleware would redirect the user
 * straight from /admin/login back to /admin and loop forever.
 */
export function middleware(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;

  const isAdminArea = pathname === "/admin" || pathname.startsWith("/admin/");
  const isPartnerArea = pathname === "/partner" || pathname.startsWith("/partner/");
  const isAdminLogin = pathname === "/admin/login";
  const isPartnerLogin = pathname === "/partner/login";

  const hasCookie = (name: string) => Boolean(request.cookies.get(name)?.value);
  const signedIn = isPartnerArea
    ? hasCookie(SESSION_COOKIES.partner)
    : hasCookie(SESSION_COOKIES.admin);

  if (!signedIn && !isAdminLogin && !isPartnerLogin) {
    const url = request.nextUrl.clone();
    url.pathname = isPartnerArea ? "/partner/login" : "/admin/login";
    url.search = "";
    return NextResponse.redirect(url);
  }

  if (signedIn && (isAdminLogin || isPartnerLogin)) {
    // An explicit flag means the page gate just bounced the user HERE on
    // purpose (expired/invalid token, not allowlisted, must change password).
    const bouncedOnPurpose = ["denied", "error", "expired", "force"].some((key) =>
      searchParams.has(key),
    );
    if (!bouncedOnPurpose) {
      const url = request.nextUrl.clone();
      url.pathname = isPartnerLogin ? "/partner" : "/admin";
      url.search = "";
      return NextResponse.redirect(url);
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/admin/:path*", "/partner/:path*"],
};
