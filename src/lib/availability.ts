import { SLOT_GRANULARITY_MIN } from '@/lib/constants';

export type WorkingHours = { weekday: number; startTime: string; endTime: string };
export type ExistingAppointment = { startsAt: string; endsAt: string };

/**
 * A block of time the barber isn't available, on one specific date.
 * `startTime`/`endTime` null means the whole day is off; otherwise only that window is blocked.
 */
export type TimeOff = { date: string; startTime: string | null; endTime: string | null };

/**
 * Different opening hours for one specific date. They replace the weekly hours for that date
 * only, and can open a day the barber normally doesn't work. Time off still applies on top.
 */
export type SpecialHours = { date: string; startTime: string; endTime: string };

type ComputeSlotsArgs = {
  workingHours: WorkingHours[]; // this barber's rows for every weekday they work
  timeOff: TimeOff[]; // full days off and partial blocked windows
  specialHours?: SpecialHours[]; // one-off hours for specific dates; these win over workingHours
  date: string; // 'YYYY-MM-DD', the day being queried
  durationMin: number; // the selected service's duration
  existingAppointments: ExistingAppointment[]; // this barber's OTHER booked appointments that day
  now: Date; // current instant, to exclude past slots on "today"
};

/** 'YYYY-MM-DD' + 'HH:MM:SS' in a fixed local offset, treated as shop-local wall-clock time. */
export function localDateTimeToUTC(date: string, time: string, offsetMinutes: number): Date {
  const [h, m, s] = time.split(':').map(Number);
  const [y, mo, d] = date.split('-').map(Number);
  // Build as if UTC, then subtract the local offset to get the true UTC instant.
  const asUtc = new Date(Date.UTC(y, mo - 1, d, h, m, s ?? 0));
  return new Date(asUtc.getTime() - offsetMinutes * 60_000);
}

/**
 * Europe/Athens offset (in minutes ahead of UTC) for a given date, accounting for DST
 * (EET/UTC+2 in winter, EEST/UTC+3 in summer). Computed via Intl rather than hardcoded.
 */
export function athensOffsetMinutes(date: string): number {
  const probe = new Date(`${date}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Athens',
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(probe);
  const localHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '12');
  return (localHour - 12) * 60;
}

function overlaps(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** True when the whole of `date` is marked off (as opposed to a partial window). */
export function isFullDayOff(timeOff: TimeOff[], date: string): boolean {
  return timeOff.some((t) => t.date === date && t.startTime === null);
}

/**
 * Computes bookable start times for one barber, one service, one day.
 * Pure function — no I/O — so it's unit-testable and reusable from both
 * the /api/availability route and the /api/appointments re-validation on submit.
 */
export function computeAvailableSlots({
  workingHours,
  timeOff,
  specialHours = [],
  date,
  durationMin,
  existingAppointments,
  now,
}: ComputeSlotsArgs): string[] {
  if (isFullDayOff(timeOff, date)) return [];

  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  const hours = specialHours.find((h) => h.date === date) ?? workingHours.find((h) => h.weekday === weekday);
  if (!hours) return [];

  const offsetMinutes = athensOffsetMinutes(date);
  const dayStart = localDateTimeToUTC(date, hours.startTime, offsetMinutes);
  const dayEnd = localDateTimeToUTC(date, hours.endTime, offsetMinutes);

  const busy = existingAppointments.map((a) => ({
    start: new Date(a.startsAt),
    end: new Date(a.endsAt),
  }));

  // Partial blocks for this date behave exactly like an existing appointment: unbookable.
  for (const block of timeOff) {
    if (block.date !== date || block.startTime === null || block.endTime === null) continue;
    busy.push({
      start: localDateTimeToUTC(date, block.startTime, offsetMinutes),
      end: localDateTimeToUTC(date, block.endTime, offsetMinutes),
    });
  }

  const slots: string[] = [];
  const stepMs = SLOT_GRANULARITY_MIN * 60_000;
  const durationMs = durationMin * 60_000;

  for (let start = dayStart.getTime(); start + durationMs <= dayEnd.getTime(); start += stepMs) {
    const slotStart = new Date(start);
    const slotEnd = new Date(start + durationMs);

    if (slotStart < now) continue;
    if (busy.some((b) => overlaps(slotStart, slotEnd, b.start, b.end))) continue;

    slots.push(slotStart.toISOString());
  }

  return slots;
}
