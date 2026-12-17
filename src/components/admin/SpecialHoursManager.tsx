'use client';

import { useActionState, useState } from 'react';
import { removeSpecialHours, saveSpecialHours, type ActionResult } from '@/lib/admin-actions';
import type { BarberSpecialHours, BarberWorkingHours } from '@/lib/types';
import { AlertIcon, CheckIcon, ClockIcon, CloseIcon } from '@/components/ui/Icon';
import { buttonPrimary, input, label } from '@/components/admin/styles';
import { SHOP_TIMEZONE } from '@/lib/constants';
import { EmptyState } from '@/components/admin/Shell';

const initialState: ActionResult | null = null;
// Matches the limit the server enforces.
const MAX_DAYS = 92;
const timeInput =
  'w-full min-w-0 border border-line bg-paper px-2.5 py-1.5 text-sm outline-none transition-colors focus:border-ink sm:flex-1';

type RowEdit = { on: boolean; start: string; end: string };

function prettyDate(iso: string, withYear = false): string {
  return new Intl.DateTimeFormat('el-GR', {
    timeZone: SHOP_TIMEZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    ...(withYear ? { year: 'numeric' } : {}),
  }).format(new Date(`${iso}T12:00:00Z`));
}

/** Every date from `from` to `to`, inclusive. Plain calendar days, no time zone involved. */
function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const cursor = new Date(`${from}T12:00:00Z`);
  const last = new Date(`${to}T12:00:00Z`);
  while (cursor <= last && out.length <= MAX_DAYS) {
    out.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

const hhmm = (t: string) => t.slice(0, 5);

export function SpecialHoursManager({
  barberId,
  weeklyHours,
  specialHours,
  ready,
}: {
  barberId: string;
  weeklyHours: BarberWorkingHours[];
  specialHours: BarberSpecialHours[];
  ready: boolean;
}) {
  const saveAction = saveSpecialHours.bind(null, barberId);
  const [state, formAction, pending] = useActionState(saveAction, initialState);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [edits, setEdits] = useState<Record<string, RowEdit>>({});
  const [handled, setHandled] = useState(state);

  // After a successful save, clear the form so the list below is the only place showing it.
  if (state !== handled) {
    setHandled(state);
    if (state?.ok) {
      setFrom('');
      setTo('');
      setEdits({});
    }
  }

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: SHOP_TIMEZONE }).format(new Date());
  const weeklyByDay = new Map(weeklyHours.map((h) => [h.weekday, h]));
  const specialByDate = new Map(specialHours.map((s) => [s.special_date, s]));

  const rangeEnd = to && to >= from ? to : from;
  const allDates = from ? datesBetween(from, rangeEnd) : [];
  const tooMany = allDates.length > MAX_DAYS;
  const dates = tooMany ? [] : allDates;

  // What each row shows before he touches it: hours already set for that date, else his
  // normal hours for that weekday, else a sensible starting point for a normally closed day.
  function baseRow(date: string): RowEdit {
    const special = specialByDate.get(date);
    if (special) return { on: true, start: hhmm(special.start_time), end: hhmm(special.end_time) };
    const weekly = weeklyByDay.get(new Date(`${date}T12:00:00Z`).getUTCDay());
    if (weekly) return { on: true, start: hhmm(weekly.start_time), end: hhmm(weekly.end_time) };
    return { on: true, start: '09:00', end: '18:00' };
  }
  const rowFor = (date: string): RowEdit => edits[date] ?? baseRow(date);
  const update = (date: string, patch: Partial<RowEdit>) =>
    setEdits((prev) => ({ ...prev, [date]: { ...rowFor(date), ...patch } }));

  function sameForAll() {
    const first = dates.map(rowFor).find((r) => r.on);
    if (!first) return;
    setEdits(Object.fromEntries(dates.map((d) => [d, { ...rowFor(d), start: first.start, end: first.end }])));
  }

  function normally(date: string): string {
    const weekly = weeklyByDay.get(new Date(`${date}T12:00:00Z`).getUTCDay());
    const usual = weekly ? `κανονικά ${hhmm(weekly.start_time)}–${hhmm(weekly.end_time)}` : 'κανονικά κλειστά';
    return specialByDate.has(date) ? `${usual} · έχει ήδη ειδικό ωράριο` : usual;
  }

  return (
    <div>
      <form action={formAction} className="border-b border-line">
        <div className="p-5">
          {!ready && (
            <p className="mb-4 flex items-start gap-2 border border-pole/30 bg-pole/5 p-4 text-sm text-pole">
              <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
              Το ειδικό ωράριο δεν έχει ενεργοποιηθεί ακόμα. Χρειάζεται ένα βήμα στο Supabase.
            </p>
          )}

          <div className="flex flex-wrap items-end gap-3">
            <label className="block">
              <span className={label}>Από</span>
              <input
                type="date"
                value={from}
                min={today}
                onChange={(e) => setFrom(e.target.value)}
                className={`tnum ${input}`}
              />
            </label>
            <label className="block">
              <span className={label}>Έως</span>
              <input
                type="date"
                value={to}
                min={from || today}
                onChange={(e) => setTo(e.target.value)}
                className={`tnum ${input}`}
              />
            </label>
          </div>
          <p className="mt-2 text-xs text-mute">
            Για μία μόνο ημέρα, άφησε το «Έως» κενό. Μετά βάλε τις ώρες για κάθε ημέρα ξεχωριστά.
          </p>

          {tooMany && (
            <p className="mt-3 flex items-start gap-2 text-sm text-pole">
              <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
              Μέχρι {MAX_DAYS} ημέρες τη φορά. Διάλεξε μικρότερο διάστημα.
            </p>
          )}
        </div>

        {dates.length > 0 && (
          <>
            {dates.length > 1 && (
              <div className="flex justify-end border-t border-line px-5 py-2.5">
                <button type="button" onClick={sameForAll} className="border border-line bg-paper px-3 py-1.5 text-xs transition-colors hover:border-ink">
                  Ίδιες ώρες με την πρώτη σε όλες
                </button>
              </div>
            )}
            <div className="divide-y divide-line border-t border-line">
              {dates.map((date) => {
                const row = rowFor(date);
                return (
                  <div key={date} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                    <input type="hidden" name="date" value={date} />
                    <label className="flex w-40 shrink-0 items-start gap-2.5">
                      <input
                        type="checkbox"
                        name={`on-${date}`}
                        checked={row.on}
                        onChange={(e) => update(date, { on: e.target.checked })}
                        className="mt-0.5 h-4 w-4 accent-ink"
                      />
                      <span>
                        <span className="tnum block text-sm font-medium">{prettyDate(date)}</span>
                        <span className="block text-xs text-mute">{normally(date)}</span>
                      </span>
                    </label>
                    {/* Stacked below sm for the same reason as the weekly hours: native time inputs
                        can be too wide to sit side by side on a small phone. */}
                    <div
                      className={`tnum flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-1 sm:flex-row sm:items-center ${
                        row.on ? '' : 'opacity-40'
                      }`}
                    >
                      <input
                        type="time"
                        aria-label={`${prettyDate(date)} — ώρα έναρξης`}
                        name={`start-${date}`}
                        value={row.start}
                        onChange={(e) => update(date, { start: e.target.value })}
                        disabled={!row.on}
                        step={900}
                        className={timeInput}
                      />
                      <span className="hidden shrink-0 text-mute sm:inline">—</span>
                      <input
                        type="time"
                        aria-label={`${prettyDate(date)} — ώρα λήξης`}
                        name={`end-${date}`}
                        value={row.end}
                        onChange={(e) => update(date, { end: e.target.value })}
                        disabled={!row.on}
                        step={900}
                        className={timeInput}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        <div className="border-t border-line px-5 py-4">
          {state && !state.ok && (
            <p className="mb-3 flex items-start gap-2 text-sm text-pole">
              <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
              {state.message}
            </p>
          )}
          {state?.ok && dates.length === 0 && (
            <p className="mb-3 flex items-start gap-2 text-sm text-done">
              <CheckIcon className="mt-0.5 h-4 w-4 shrink-0" />
              Αποθηκεύτηκε. Οι πελάτες βλέπουν ήδη τις νέες ώρες.
            </p>
          )}
          <button type="submit" disabled={pending || dates.length === 0} className={buttonPrimary}>
            {pending ? 'Αποθήκευση…' : 'Αποθήκευση ειδικού ωραρίου'}
          </button>
        </div>
      </form>

      {specialHours.length === 0 ? (
        <EmptyState
          icon={<ClockIcon className="h-6 w-6" />}
          title="Κανένα ειδικό ωράριο"
          description="Οι ημέρες που ορίζεις εδώ έχουν αυτές τις ώρες αντί για το εβδομαδιαίο ωράριο. Όλες οι άλλες ημέρες μένουν ίδιες."
        />
      ) : (
        <ul className="divide-y divide-line">
          {specialHours.map((day) => (
            <li key={day.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
              <span className="min-w-0">
                <span className="tnum block text-sm font-medium">{prettyDate(day.special_date, true)}</span>
                <span className="tnum block text-xs text-mute">
                  {hhmm(day.start_time)} – {hhmm(day.end_time)}
                </span>
              </span>
              <form action={removeSpecialHours.bind(null, barberId, day.id)}>
                <button
                  type="submit"
                  aria-label={`Επαναφορά κανονικού ωραρίου ${day.special_date}`}
                  title="Επαναφορά κανονικού ωραρίου"
                  className="flex h-8 w-8 items-center justify-center border border-line text-mute transition-colors hover:border-pole hover:text-pole"
                >
                  <CloseIcon className="h-3.5 w-3.5" />
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
