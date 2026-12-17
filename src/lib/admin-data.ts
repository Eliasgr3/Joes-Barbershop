import { createSupabaseServerClient } from '@/lib/supabase/server';
import { isSupabaseConfigured } from '@/lib/config';
import { dedupeCustomers, type KnownCustomer } from '@/lib/customer-search';
import type {
  AppointmentStatus,
  AppointmentWithRelations,
  Barber,
  BarberDayOff,
  BarberSpecialHours,
  BarberWorkingHours,
  Service,
} from '@/lib/types';
import { SHOP_TIMEZONE } from '@/lib/constants';

// Every function here guards on isSupabaseConfigured() and returns an empty/default result
// instead of throwing: Next.js can render a route's layout and page concurrently, so the
// admin layout's "not configured" bail-out can't be relied on alone to stop these queries
// from running before Supabase env vars are set.

export async function getAllBarbers(): Promise<Barber[]> {
  if (!isSupabaseConfigured()) return [];
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from('barbers').select('*').order('sort_order');
  return data ?? [];
}

export async function getBarberById(id: string): Promise<Barber | null> {
  if (!isSupabaseConfigured()) return null;
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from('barbers').select('*').eq('id', id).single();
  return data ?? null;
}

export async function getAllServices(): Promise<Service[]> {
  if (!isSupabaseConfigured()) return [];
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from('services').select('*').order('sort_order');
  return data ?? [];
}

export async function getWorkingHours(barberId: string): Promise<BarberWorkingHours[]> {
  if (!isSupabaseConfigured()) return [];
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from('barber_working_hours')
    .select('*')
    .eq('barber_id', barberId)
    .order('weekday');
  return data ?? [];
}

export async function getDaysOff(barberId: string): Promise<BarberDayOff[]> {
  if (!isSupabaseConfigured()) return [];
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from('barber_days_off')
    .select('*')
    .eq('barber_id', barberId)
    .order('off_date');
  return data ?? [];
}

/**
 * Upcoming special-hours dates for one barber, soonest first. `ready` is false while the
 * Supabase step that creates the table hasn't been run yet, so the admin can say so plainly.
 */
export async function getSpecialHours(barberId: string): Promise<{ rows: BarberSpecialHours[]; ready: boolean }> {
  if (!isSupabaseConfigured()) return { rows: [], ready: true };
  const supabase = await createSupabaseServerClient();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: SHOP_TIMEZONE }).format(new Date());
  const { data, error } = await supabase
    .from('barber_special_hours')
    .select('*')
    .eq('barber_id', barberId)
    .gte('special_date', today)
    .order('special_date');
  if (error) {
    const missingTable = error.code === '42P01' || error.code === 'PGRST205';
    if (!missingTable) console.error('[admin] load special hours failed:', error.message);
    return { rows: [], ready: !missingTable };
  }
  return { rows: data ?? [], ready: true };
}

/** Everyone who has ever had a booking, most recent first. Feeds the walk-in form's name suggestions. */
export async function getKnownCustomers(): Promise<KnownCustomer[]> {
  if (!isSupabaseConfigured()) return [];
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from('appointments')
    .select('customer_name, customer_phone')
    .order('created_at', { ascending: false })
    .limit(2000);
  return dedupeCustomers(data ?? []);
}

type AppointmentFilters = {
  from?: string; // ISO
  to?: string; // ISO
  barberId?: string;
  status?: AppointmentStatus;
};

export async function getAppointments(filters: AppointmentFilters = {}): Promise<AppointmentWithRelations[]> {
  if (!isSupabaseConfigured()) return [];
  const supabase = await createSupabaseServerClient();
  let query = supabase
    .from('appointments')
    .select('*, barber:barbers(id, name), service:services(id, name, duration_min)')
    .order('starts_at', { ascending: true });

  if (filters.from) query = query.gte('starts_at', filters.from);
  if (filters.to) query = query.lte('starts_at', filters.to);
  if (filters.barberId) query = query.eq('barber_id', filters.barberId);
  if (filters.status) query = query.eq('status', filters.status);

  const { data } = await query;
  return (data as AppointmentWithRelations[] | null) ?? [];
}

export async function getRevenueSummary(from: string, to: string) {
  const appointments = await getAppointments({ from, to });
  // Confirmed rule: booked + completed count; cancelled + no_show are excluded.
  const counted = appointments.filter((a) => a.status === 'booked' || a.status === 'completed');

  const totalCents = counted.reduce((sum, a) => sum + a.price_cents_at_booking, 0);

  const byService = new Map<string, { name: string; cents: number; count: number }>();
  const byBarber = new Map<string, { name: string; cents: number; count: number }>();
  const byDay = new Map<string, number>();

  for (const a of counted) {
    const svc = byService.get(a.service.id) ?? { name: a.service.name, cents: 0, count: 0 };
    svc.cents += a.price_cents_at_booking;
    svc.count += 1;
    byService.set(a.service.id, svc);

    const brb = byBarber.get(a.barber.id) ?? { name: a.barber.name, cents: 0, count: 0 };
    brb.cents += a.price_cents_at_booking;
    brb.count += 1;
    byBarber.set(a.barber.id, brb);

    const day = a.starts_at.slice(0, 10);
    byDay.set(day, (byDay.get(day) ?? 0) + a.price_cents_at_booking);
  }

  return {
    totalCents,
    appointmentCount: counted.length,
    byService: [...byService.values()].sort((a, b) => b.cents - a.cents),
    byBarber: [...byBarber.values()].sort((a, b) => b.cents - a.cents),
    byDay: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)),
  };
}
