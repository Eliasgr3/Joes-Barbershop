import 'server-only';
import { createHmac } from 'node:crypto';
import { isIPv6 } from 'node:net';
import { headers } from 'next/headers';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { SHOP_INFO } from '@/lib/constants';

/**
 * Attempts allowed per internet connection. Deliberately generous: mobile networks and the
 * shop's own Wi-Fi put many real people behind one address. Never limited per phone number,
 * because the shop legitimately books several appointments under the same one.
 */
const LIMITS = {
  login: { max: 10, windowSeconds: 15 * 60 },
  lookup: { max: 20, windowSeconds: 10 * 60 },
  cancel: { max: 20, windowSeconds: 10 * 60 },
  booking: { max: 40, windowSeconds: 60 * 60 },
} as const;

export const TOO_MANY_ATTEMPTS = `Πολλές προσπάθειες. Δοκίμασε ξανά αργότερα ή κάλεσέ μας στο ${SHOP_INFO.phoneDisplay}.`;

/** One IPv6 connection owns a whole /64 block, so only the first half identifies it. */
function networkOf(ip: string): string {
  if (!isIPv6(ip) || ip.includes('.')) return ip;
  const [head, tail = ''] = ip.split('::');
  const start = head ? head.split(':') : [];
  const end = tail ? tail.split(':') : [];
  const zeros = Array<string>(Math.max(0, 8 - start.length - end.length)).fill('0');
  return [...start, ...zeros, ...end]
    .slice(0, 4)
    .map((part) => parseInt(part, 16).toString(16))
    .join(':');
}

/**
 * True when this visitor may carry on. If the counter can't be reached, or its database
 * function (migration 0006) isn't installed yet, the request is allowed: a real customer must
 * never be turned away because the counter is down.
 */
export async function withinRateLimit(action: keyof typeof LIMITS): Promise<boolean> {
  // Set by Netlify itself. Unlike x-forwarded-for, a visitor can't fake it.
  const ip = (await headers()).get('x-nf-client-connection-ip');
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!ip || !secret) return true;

  // Only a keyed scramble of the address is stored, never the address itself.
  const visitor = createHmac('sha256', secret).update(networkOf(ip)).digest('hex').slice(0, 32);
  const { max, windowSeconds } = LIMITS[action];

  try {
    const { data, error } = await createSupabaseAdminClient()
      .rpc('hit_rate_limit', {
        p_bucket: `${action}:${visitor}`,
        p_max: max,
        p_window_seconds: windowSeconds,
      })
      .abortSignal(AbortSignal.timeout(1500));
    if (error) {
      console.warn('[rate-limit] unavailable:', error.message);
      return true;
    }
    return data !== false;
  } catch (error) {
    console.warn('[rate-limit] unavailable:', error);
    return true;
  }
}
