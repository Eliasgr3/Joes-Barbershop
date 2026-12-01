/**
 * Every Supabase call happens on the server, so nothing in the browser needs to read the login
 * cookie. httpOnly keeps it out of reach of any script that ever ends up on a page.
 */
export const AUTH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/',
} as const;
