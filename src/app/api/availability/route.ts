import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { computeAvailableSlots, type SpecialHours, type TimeOff, type WorkingHours } from '@/lib/availability';
import { availabilityQuerySchema } from '@/lib/validation';
import { FALLBACK_SERVICES } from '@/lib/fallback-data';
import { FALLBACK_WORKING_HOURS } from '@/lib/fallback-hours';

const supabaseConfigured = Boolean(
  process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY,
);

export async function GET(request: NextRequest) {
  const parsed = availabilityQuerySchema.safeParse({
    barberId: request.nextUrl.searchParams.get('barberId'),
    serviceId: request.nextUrl.searchParams.get('serviceId'),
    date: request.nextUrl.searchParams.get('date'),
  });
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_query' }, { status: 400 });
  }
  const { barberId, serviceId, date } = parsed.data;

  if (!supabaseConfigured) {
    const service = FALLBACK_SERVICES.find((s) => s.id === serviceId);
    if (!service || barberId !== 'fallback-barber-1') {
      return NextResponse.json({ slots: [] });
    }
    const slots = computeAvailableSlots({
      workingHours: FALLBACK_WORKING_HOURS,
      timeOff: [],
      date,
      durationMin: service.duration_min,
      existingAppointments: [],
      now: new Date(),
    });
    return NextResponse.json({ slots, demo: true });
  }

  const supabase = createSupabaseAdminClient();

  const [
    { data: service },
    { data: hoursRows },
    { data: daysOffRows },
    { data: specialRows },
    { data: appointmentRows },
  ] = await Promise.all([
    supabase.from('services').select('duration_min').eq('id', serviceId).single(),
    supabase.from('barber_working_hours').select('weekday, start_time, end_time').eq('barber_id', barberId),
    supabase.from('barber_days_off').select('*').eq('barber_id', barberId).eq('off_date', date),
    // If this table isn't set up yet the query just returns nothing and the weekly hours apply.
    supabase
      .from('barber_special_hours')
      .select('special_date, start_time, end_time')
      .eq('barber_id', barberId)
      .eq('special_date', date),
    supabase
      .from('appointments')
      .select('starts_at, ends_at')
      .eq('barber_id', barberId)
      // A finished visit still used up that time. Only a cancellation (or a no-show,
      // where the barber deliberately frees the chair) reopens a slot.
      .in('status', ['booked', 'completed'])
      .gte('starts_at', `${date}T00:00:00Z`)
      .lte('starts_at', `${date}T23:59:59Z`),
  ]);

  if (!service) {
    return NextResponse.json({ error: 'service_not_found' }, { status: 404 });
  }

  const workingHours: WorkingHours[] = (hoursRows ?? []).map((h) => ({
    weekday: h.weekday,
    startTime: h.start_time,
    endTime: h.end_time,
  }));
  const timeOff: TimeOff[] = (daysOffRows ?? []).map((d) => ({
    date: d.off_date,
    startTime: d.start_time ?? null,
    endTime: d.end_time ?? null,
  }));
  const specialHours: SpecialHours[] = (specialRows ?? []).map((s) => ({
    date: s.special_date,
    startTime: s.start_time,
    endTime: s.end_time,
  }));
  const existingAppointments = (appointmentRows ?? []).map((a) => ({
    startsAt: a.starts_at,
    endsAt: a.ends_at,
  }));

  const slots = computeAvailableSlots({
    workingHours,
    timeOff,
    specialHours,
    date,
    durationMin: service.duration_min,
    existingAppointments,
    now: new Date(),
  });

  return NextResponse.json({ slots });
}
