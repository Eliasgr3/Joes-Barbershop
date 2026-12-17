'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { athensOffsetMinutes, localDateTimeToUTC } from '@/lib/availability';
import { TOO_MANY_ATTEMPTS, withinRateLimit } from '@/lib/rate-limit';
import {
  appointmentStatusUpdateSchema,
  barberFormSchema,
  isUuid,
  manualAppointmentSchema,
  serviceFormSchema,
} from '@/lib/validation';
import { SHOP_TIMEZONE } from '@/lib/constants';

export type ActionResult = { ok: true } | { ok: false; message: string };

const SESSION_EXPIRED: ActionResult = {
  ok: false,
  message: 'Η σύνδεσή σου έληξε. Συνδέσου ξανά και δοκίμασε πάλι.',
};

/**
 * Server actions can be called directly, without opening an admin page, so each one checks the
 * login itself. The database rules are the second lock. Null means nobody is signed in.
 */
async function getAdminClient() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user ? supabase : null;
}

/** Keeps the technical details in the server log and shows the shop a plain message. */
function saveFailed(action: string, error: { message: string }): ActionResult {
  console.error(`[admin] ${action} failed:`, error.message);
  return { ok: false, message: 'Κάτι πήγε στραβά και δεν αποθηκεύτηκε. Δοκίμασε ξανά.' };
}

export async function signIn(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const email = String(formData.get('email') ?? '');
  const password = String(formData.get('password') ?? '');
  if (!(await withinRateLimit('login'))) return { ok: false, message: TOO_MANY_ATTEMPTS };

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return { ok: false, message: 'Λάθος email ή κωδικός.' };
  redirect('/admin');
}

export async function signOut() {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  redirect('/admin/login');
}

// ---- Services ----

export async function createService(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const parsed = serviceFormSchema.safeParse({
    name: formData.get('name'),
    description: formData.get('description') ?? '',
    priceEuros: Number(formData.get('priceEuros')),
    durationMin: Number(formData.get('durationMin')),
    isActive: formData.get('isActive') === 'on',
  });
  if (!parsed.success) return { ok: false, message: 'Μη έγκυρα στοιχεία υπηρεσίας.' };

  const supabase = await getAdminClient();
  if (!supabase) return SESSION_EXPIRED;
  const { error } = await supabase.from('services').insert({
    name: parsed.data.name,
    description: parsed.data.description || null,
    price_cents: Math.round(parsed.data.priceEuros * 100),
    duration_min: parsed.data.durationMin,
    is_active: parsed.data.isActive,
  });
  if (error) return saveFailed('save service', error);
  revalidatePath('/admin/services');
  return { ok: true };
}

export async function updateService(id: string, _prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const parsed = serviceFormSchema.safeParse({
    name: formData.get('name'),
    description: formData.get('description') ?? '',
    priceEuros: Number(formData.get('priceEuros')),
    durationMin: Number(formData.get('durationMin')),
    isActive: formData.get('isActive') === 'on',
  });
  if (!parsed.success) return { ok: false, message: 'Μη έγκυρα στοιχεία υπηρεσίας.' };

  const supabase = await getAdminClient();
  if (!supabase) return SESSION_EXPIRED;
  const { error } = await supabase
    .from('services')
    .update({
      name: parsed.data.name,
      description: parsed.data.description || null,
      price_cents: Math.round(parsed.data.priceEuros * 100),
      duration_min: parsed.data.durationMin,
      is_active: parsed.data.isActive,
    })
    .eq('id', id);
  if (error) return saveFailed('save service', error);
  revalidatePath('/admin/services');
  return { ok: true };
}

// ---- Barbers ----

export async function createBarber(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const parsed = barberFormSchema.safeParse({
    name: formData.get('name'),
    isActive: formData.get('isActive') === 'on',
  });
  if (!parsed.success) return { ok: false, message: 'Μη έγκυρο όνομα κουρέα.' };

  const supabase = await getAdminClient();
  if (!supabase) return SESSION_EXPIRED;
  const { error } = await supabase.from('barbers').insert({ name: parsed.data.name, is_active: parsed.data.isActive });
  if (error) return saveFailed('save barber', error);
  revalidatePath('/admin/barbers');
  return { ok: true };
}

export async function updateBarber(id: string, _prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  const parsed = barberFormSchema.safeParse({
    name: formData.get('name'),
    isActive: formData.get('isActive') === 'on',
  });
  if (!parsed.success) return { ok: false, message: 'Μη έγκυρο όνομα κουρέα.' };

  const supabase = await getAdminClient();
  if (!supabase) return SESSION_EXPIRED;
  const { error } = await supabase
    .from('barbers')
    .update({ name: parsed.data.name, is_active: parsed.data.isActive })
    .eq('id', id);
  if (error) return saveFailed('save barber', error);
  revalidatePath('/admin/barbers');
  revalidatePath(`/admin/barbers/${id}`);
  return { ok: true };
}

export async function setWorkingHours(barberId: string, formData: FormData): Promise<void> {
  const supabase = await getAdminClient();
  if (!supabase) redirect('/admin/login');

  // Replace-all: delete existing rows for this barber, insert the submitted set.
  await supabase.from('barber_working_hours').delete().eq('barber_id', barberId);

  const rows: { barber_id: string; weekday: number; start_time: string; end_time: string }[] = [];
  for (let weekday = 0; weekday <= 6; weekday++) {
    const enabled = formData.get(`day-${weekday}-enabled`) === 'on';
    if (!enabled) continue;
    const start = String(formData.get(`day-${weekday}-start`) ?? '');
    const end = String(formData.get(`day-${weekday}-end`) ?? '');
    if (!start || !end || start >= end) continue;
    rows.push({ barber_id: barberId, weekday, start_time: `${start}:00`, end_time: `${end}:00` });
  }

  if (rows.length > 0) {
    await supabase.from('barber_working_hours').insert(rows);
  }
  revalidatePath(`/admin/barbers/${barberId}`);
}

export async function addDayOff(
  barberId: string,
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const offDate = String(formData.get('offDate') ?? '');
  const reason = String(formData.get('reason') ?? '');
  const scope = String(formData.get('scope') ?? 'full');
  const startTime = String(formData.get('startTime') ?? '');
  const endTime = String(formData.get('endTime') ?? '');

  if (!offDate) return { ok: false, message: 'Διάλεξε ημερομηνία.' };

  const partial = scope === 'partial';
  if (partial) {
    if (!startTime || !endTime) return { ok: false, message: 'Συμπλήρωσε ώρα από και ώρα έως.' };
    if (startTime >= endTime) return { ok: false, message: 'Η ώρα λήξης πρέπει να είναι μετά την ώρα έναρξης.' };
  }

  const supabase = await getAdminClient();
  if (!supabase) return SESSION_EXPIRED;
  const { error } = await supabase.from('barber_days_off').insert({
    barber_id: barberId,
    off_date: offDate,
    reason: reason || null,
    start_time: partial ? `${startTime}:00` : null,
    end_time: partial ? `${endTime}:00` : null,
  });

  if (error) {
    // The partial unique index rejects a second whole-day entry for the same date.
    if (error.code === '23505') return { ok: false, message: 'Αυτή η ημέρα είναι ήδη κλειστή.' };
    return saveFailed('add day off', error);
  }

  revalidatePath(`/admin/barbers/${barberId}`);
  revalidatePath('/admin');
  return { ok: true };
}

export async function removeDayOff(barberId: string, dayOffId: string): Promise<void> {
  const supabase = await getAdminClient();
  if (!supabase) redirect('/admin/login');
  await supabase.from('barber_days_off').delete().eq('id', dayOffId);
  revalidatePath(`/admin/barbers/${barberId}`);
}

// ---- Special hours (different hours on specific dates only) ----

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;
// Enough for a couple of months in one go; more than that is almost certainly a typo in a date.
const MAX_SPECIAL_DAYS = 92;

function prettyShopDate(iso: string): string {
  return new Intl.DateTimeFormat('el-GR', {
    timeZone: SHOP_TIMEZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${iso}T12:00:00Z`));
}

function isRealDate(iso: string): boolean {
  if (!ISO_DATE.test(iso)) return false;
  const d = new Date(`${iso}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

export async function saveSpecialHours(
  barberId: string,
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  if (!isUuid(barberId)) return { ok: false, message: 'Ο κουρέας δεν βρέθηκε.' };

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: SHOP_TIMEZONE }).format(new Date());
  const dates = [...new Set(formData.getAll('date').map(String))];
  if (dates.length > MAX_SPECIAL_DAYS) {
    return { ok: false, message: `Μέχρι ${MAX_SPECIAL_DAYS} ημέρες τη φορά. Διάλεξε μικρότερο διάστημα.` };
  }

  const rows: { barber_id: string; special_date: string; start_time: string; end_time: string }[] = [];
  for (const date of dates) {
    if (!isRealDate(date) || date < today) return { ok: false, message: 'Μη έγκυρη ημερομηνία.' };
    if (formData.get(`on-${date}`) !== 'on') continue;
    const start = String(formData.get(`start-${date}`) ?? '');
    const end = String(formData.get(`end-${date}`) ?? '');
    if (!HH_MM.test(start) || !HH_MM.test(end)) {
      return { ok: false, message: `Συμπλήρωσε ώρα από και ώρα έως για ${prettyShopDate(date)}.` };
    }
    if (start >= end) {
      return {
        ok: false,
        message: `${prettyShopDate(date)}: η ώρα λήξης πρέπει να είναι μετά την ώρα έναρξης.`,
      };
    }
    rows.push({ barber_id: barberId, special_date: date, start_time: `${start}:00`, end_time: `${end}:00` });
  }
  if (rows.length === 0) return { ok: false, message: 'Διάλεξε τουλάχιστον μία ημέρα.' };

  const supabase = await getAdminClient();
  if (!supabase) return SESSION_EXPIRED;
  // Saving a date that already has special hours replaces them, so changing them is just saving again.
  const { error } = await supabase
    .from('barber_special_hours')
    .upsert(rows, { onConflict: 'barber_id,special_date' });

  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205') {
      return {
        ok: false,
        message: 'Το ειδικό ωράριο δεν έχει ενεργοποιηθεί ακόμα. Χρειάζεται ένα βήμα στο Supabase.',
      };
    }
    return saveFailed('save special hours', error);
  }

  revalidatePath(`/admin/barbers/${barberId}`);
  revalidatePath('/admin');
  return { ok: true };
}

export async function removeSpecialHours(barberId: string, specialId: string): Promise<void> {
  const supabase = await getAdminClient();
  if (!supabase) redirect('/admin/login');
  if (!isUuid(specialId)) return;
  await supabase.from('barber_special_hours').delete().eq('id', specialId);
  revalidatePath(`/admin/barbers/${barberId}`);
}

// ---- Appointments ----

export async function createManualAppointment(
  _prev: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  const date = String(formData.get('date') ?? '');
  const time = String(formData.get('time') ?? '');
  // The admin types a wall-clock time meaning "Athens local time" — the server this runs on
  // is not itself in Athens, so this needs the same DST-aware conversion the public booking
  // flow uses (a plain `new Date(...)`  here would silently be off by 2-3 hours in production).
  const startsAtIso =
    date && time ? localDateTimeToUTC(date, `${time}:00`, athensOffsetMinutes(date)).toISOString() : '';
  const parsed = manualAppointmentSchema.safeParse({
    barberId: formData.get('barberId'),
    serviceId: formData.get('serviceId'),
    startsAt: startsAtIso,
    customerName: formData.get('customerName'),
    customerPhone: formData.get('customerPhone'),
    customerEmail: formData.get('customerEmail') ?? '',
    notes: formData.get('notes') ?? '',
  });
  if (!parsed.success) return { ok: false, message: 'Μη έγκυρα στοιχεία ραντεβού.' };

  const supabase = await getAdminClient();
  if (!supabase) return SESSION_EXPIRED;
  const { data: service } = await supabase
    .from('services')
    .select('price_cents, duration_min')
    .eq('id', parsed.data.serviceId)
    .single();
  if (!service) return { ok: false, message: 'Η υπηρεσία δεν βρέθηκε.' };

  const startsAt = new Date(parsed.data.startsAt);
  const endsAt = new Date(startsAt.getTime() + service.duration_min * 60_000);

  const { error } = await supabase.from('appointments').insert({
    barber_id: parsed.data.barberId,
    service_id: parsed.data.serviceId,
    starts_at: startsAt.toISOString(),
    ends_at: endsAt.toISOString(),
    status: 'booked',
    customer_name: parsed.data.customerName,
    customer_phone: parsed.data.customerPhone,
    customer_email: parsed.data.customerEmail || null,
    notes: parsed.data.notes || null,
    source: 'admin',
    price_cents_at_booking: service.price_cents,
  });

  if (error) {
    if (error.code === '23P01') return { ok: false, message: 'Αυτή η ώρα είναι ήδη κλεισμένη για αυτόν τον κουρέα.' };
    return saveFailed('create appointment', error);
  }

  revalidatePath('/admin');
  revalidatePath('/admin/appointments');
  revalidatePath('/admin/revenue');
  return { ok: true };
}

export async function updateAppointmentStatus(
  appointmentId: string,
  status: 'booked' | 'completed' | 'cancelled' | 'no_show',
): Promise<void> {
  if (!appointmentStatusUpdateSchema.safeParse({ status }).success) return;

  const supabase = await getAdminClient();
  if (!supabase) redirect('/admin/login');
  await supabase.from('appointments').update({ status }).eq('id', appointmentId);
  revalidatePath('/admin');
  revalidatePath('/admin/appointments');
  revalidatePath('/admin/revenue');
}
