import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { AUTH_COOKIE_OPTIONS } from '@/lib/supabase/cookie-options';
import type { Database } from '@/lib/types';

/** Cookie-aware client for Server Components / Route Handlers — respects the signed-in admin's RLS. */
export async function createSupabaseServerClient() {
  const cookieStore = await cookies();

  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookieOptions: AUTH_COOKIE_OPTIONS,
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
          } catch {
            // setAll is called from a Server Component where cookies can't be written;
            // middleware refreshes the session instead, so this is safe to ignore.
          }
        },
      },
    },
  );
}
