/**
 * Arbeitstage: Speicherung ausschließlich verschlüsselt.
 *  - work_entries   payload {date, note, breakMode, breakMinutes}
 *  - work_intervals payload {start, end} (kind work|break, position)
 *  - absences       payload {date, type, creditedMinutes, note}
 * day_key = blindIndex(userId, date, 'day'). Jede Abfrage ist auf user_id beschränkt.
 */
import { randomUUID } from 'node:crypto';
import {
  addDays,
  checkOverlapWithNextDay,
  validateDayInput,
  type AbsenceInput,
  type BreakMode,
  type DayInput,
  type DayRecord,
  type ISODate,
  type TimeRange,
} from '@azb/shared';
import { db, isDuplicateError, tbl } from '../db/knex';
import { Errors } from '../errors';
import { blindIndex, decryptForUser, encryptForUser, registerReencryptHook, type ReencryptAllForUser } from '../crypto/index';

interface EntryPayload {
  date: ISODate;
  note: string;
  breakMode: BreakMode;
  breakMinutes: number;
}
interface AbsencePayload extends AbsenceInput {
  date: ISODate;
}
interface EntryRow {
  id: string;
  user_id: number;
  day_key: string;
  payload_enc: string;
  created_at: Date;
  updated_at: Date;
}
interface IntervalRow {
  id: string;
  entry_id: string;
  user_id: number;
  kind: 'work' | 'break';
  position: number;
  payload_enc: string;
}
type AbsenceRow = EntryRow;

const T = {
  entries: () => tbl('work_entries'),
  intervals: () => tbl('work_intervals'),
  absences: () => tbl('absences'),
};

const aad = (table: string, userId: number, id: string) => `${table}:${userId}:${id}`;

export function dayKey(userId: number, date: ISODate): Promise<string> {
  return blindIndex(userId, date, 'day');
}

/** true, wenn die Eingabe keinerlei Inhalt hat (→ Tag löschen) */
export function isEmptyDayInput(input: DayInput): boolean {
  return input.intervals.length === 0 && !input.absence && !input.note.trim();
}

/** Normalisiert die Eingabe (Pausenfelder nur im passenden Modus). */
function normalize(input: DayInput): DayInput {
  return {
    intervals: input.intervals.map((i) => ({ start: i.start, end: i.end })),
    breakMode: input.breakMode,
    breaks: input.breakMode === 'intervals' ? input.breaks.map((b) => ({ start: b.start, end: b.end })) : [],
    breakMinutes: input.breakMode === 'duration' ? input.breakMinutes : 0,
    note: input.note,
    absence: input.absence
      ? { type: input.absence.type, creditedMinutes: input.absence.creditedMinutes ?? null, note: input.absence.note ?? '' }
      : null,
  };
}

function maxDate(a: Date | null, b: Date | null): string {
  const t = Math.max(a ? new Date(a).getTime() : 0, b ? new Date(b).getTime() : 0);
  return new Date(t || Date.now()).toISOString();
}

async function assemble(
  userId: number,
  entries: EntryRow[],
  intervals: IntervalRow[],
  absences: AbsenceRow[],
): Promise<DayRecord[]> {
  const byEntry = new Map<string, IntervalRow[]>();
  for (const iv of intervals) {
    const list = byEntry.get(iv.entry_id) ?? [];
    list.push(iv);
    byEntry.set(iv.entry_id, list);
  }
  const records = new Map<ISODate, DayRecord & { _entryUpdated: Date | null; _absUpdated: Date | null }>();
  const blank = (date: ISODate) => ({
    date, intervals: [] as TimeRange[], breakMode: 'none' as BreakMode, breaks: [] as TimeRange[], breakMinutes: 0, note: '',
    absence: null as AbsenceInput | null, updatedAt: '', _entryUpdated: null as Date | null, _absUpdated: null as Date | null,
  });

  await Promise.all(
    entries.map(async (e) => {
      const p = await decryptForUser<EntryPayload>(userId, e.payload_enc, aad('work_entries', userId, e.id));
      const ivRows = (byEntry.get(e.id) ?? []).sort((a, b) => a.position - b.position);
      const decoded = await Promise.all(
        ivRows.map(async (r) => ({
          kind: r.kind,
          range: await decryptForUser<TimeRange>(userId, r.payload_enc, aad('work_intervals', userId, r.id)),
        })),
      );
      const rec = records.get(p.date) ?? blank(p.date);
      rec.note = p.note ?? '';
      rec.breakMode = p.breakMode ?? 'none';
      rec.breakMinutes = p.breakMinutes ?? 0;
      rec.intervals = decoded.filter((d) => d.kind === 'work').map((d) => ({ start: d.range.start, end: d.range.end }));
      rec.breaks = decoded.filter((d) => d.kind === 'break').map((d) => ({ start: d.range.start, end: d.range.end }));
      rec._entryUpdated = e.updated_at;
      records.set(p.date, rec);
    }),
  );
  await Promise.all(
    absences.map(async (a) => {
      const p = await decryptForUser<AbsencePayload>(userId, a.payload_enc, aad('absences', userId, a.id));
      const rec = records.get(p.date) ?? blank(p.date);
      rec.absence = { type: p.type, creditedMinutes: p.creditedMinutes ?? null, note: p.note ?? '' };
      rec._absUpdated = a.updated_at;
      records.set(p.date, rec);
    }),
  );
  return [...records.values()]
    .map(({ _entryUpdated, _absUpdated, ...r }) => ({ ...r, updatedAt: maxDate(_entryUpdated, _absUpdated) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Alle Tage des Benutzers (optional gefiltert), aufsteigend sortiert. Filter nach dem Entschlüsseln. */
export async function listDayRecords(userId: number, from?: ISODate, to?: ISODate): Promise<DayRecord[]> {
  const [entries, intervals, absences] = await Promise.all([
    db(T.entries()).where({ user_id: userId }).select('*') as Promise<EntryRow[]>,
    db(T.intervals()).where({ user_id: userId }).select('*') as Promise<IntervalRow[]>,
    db(T.absences()).where({ user_id: userId }).select('*') as Promise<AbsenceRow[]>,
  ]);
  const all = await assemble(userId, entries, intervals, absences);
  return all.filter((r) => (!from || r.date >= from) && (!to || r.date <= to));
}

export async function getDayRecord(userId: number, date: ISODate): Promise<DayRecord | null> {
  const key = await dayKey(userId, date);
  const [entry, absence] = await Promise.all([
    db(T.entries()).where({ user_id: userId, day_key: key }).first() as Promise<EntryRow | undefined>,
    db(T.absences()).where({ user_id: userId, day_key: key }).first() as Promise<AbsenceRow | undefined>,
  ]);
  if (!entry && !absence) return null;
  const intervals = entry
    ? ((await db(T.intervals()).where({ user_id: userId, entry_id: entry.id }).select('*')) as IntervalRow[])
    : [];
  const recs = await assemble(userId, entry ? [entry] : [], intervals, absence ? [absence] : []);
  return recs.find((r) => r.date === date) ?? null;
}

/** Validiert und speichert einen Tag (Upsert). 400 bei ungültiger Eingabe, 409 bei Überschneidung. */
export async function upsertDay(userId: number, date: ISODate, rawInput: DayInput): Promise<DayRecord> {
  const input = normalize(rawInput);
  const errors = validateDayInput(input);
  if (errors.length) throw Errors.validation(errors[0], { errors });

  const [prev, next] = await Promise.all([
    getDayRecord(userId, addDays(date, -1)),
    getDayRecord(userId, addDays(date, 1)),
  ]);
  if (prev && checkOverlapWithNextDay(prev, input)) {
    throw Errors.conflict('Der Eintrag des Vortags reicht über Mitternacht in den Arbeitsbeginn dieses Tages.');
  }
  const overlapNext = next ? checkOverlapWithNextDay(input, next) : null;
  if (overlapNext) throw Errors.conflict(overlapNext);

  const key = await dayKey(userId, date);
  const needsEntry = input.intervals.length > 0 || input.note.trim() !== '' || !input.absence;
  const entryId = randomUUID();
  const absenceId = randomUUID();

  // Alles vor der Transaktion verschlüsseln (kurze Sperrzeiten)
  const entryPayload = needsEntry
    ? await encryptForUser(
        userId,
        { date, note: input.note, breakMode: input.breakMode, breakMinutes: input.breakMinutes } satisfies EntryPayload,
        aad('work_entries', userId, entryId),
      )
    : null;
  const intervalRows = needsEntry
    ? await Promise.all(
        [
          ...input.intervals.map((r, i) => ({ kind: 'work' as const, position: i, r })),
          ...input.breaks.map((r, i) => ({ kind: 'break' as const, position: i, r })),
        ].map(async (x) => {
          const id = randomUUID();
          return {
            id,
            entry_id: entryId,
            user_id: userId,
            kind: x.kind,
            position: x.position,
            payload_enc: await encryptForUser(userId, { start: x.r.start, end: x.r.end }, aad('work_intervals', userId, id)),
          };
        }),
      )
    : [];
  const absencePayload = input.absence
    ? await encryptForUser(userId, { date, ...input.absence } satisfies AbsencePayload, aad('absences', userId, absenceId))
    : null;

  const now = new Date();
  try {
    await db.transaction(async (trx) => {
      const oldEntry = (await trx(T.entries()).where({ user_id: userId, day_key: key }).forUpdate().first()) as EntryRow | undefined;
      const oldAbs = (await trx(T.absences()).where({ user_id: userId, day_key: key }).forUpdate().first()) as AbsenceRow | undefined;
      if (oldEntry) {
        await trx(T.intervals()).where({ user_id: userId, entry_id: oldEntry.id }).delete();
        await trx(T.entries()).where({ user_id: userId, id: oldEntry.id }).delete();
      }
      if (oldAbs) await trx(T.absences()).where({ user_id: userId, id: oldAbs.id }).delete();

      if (entryPayload) {
        await trx(T.entries()).insert({
          id: entryId, user_id: userId, day_key: key, payload_enc: entryPayload,
          created_at: oldEntry?.created_at ?? now, updated_at: now,
        });
        if (intervalRows.length) await trx(T.intervals()).insert(intervalRows);
      }
      if (absencePayload) {
        await trx(T.absences()).insert({
          id: absenceId, user_id: userId, day_key: key, payload_enc: absencePayload,
          created_at: oldAbs?.created_at ?? now, updated_at: now,
        });
      }
    });
  } catch (err) {
    if (isDuplicateError(err)) throw Errors.conflict('Der Tag wurde gleichzeitig geändert. Bitte erneut versuchen.');
    throw err;
  }
  return { date, ...input, updatedAt: now.toISOString() };
}

export async function deleteDay(userId: number, date: ISODate): Promise<void> {
  const key = await dayKey(userId, date);
  await db.transaction(async (trx) => {
    const entries = (await trx(T.entries()).where({ user_id: userId, day_key: key }).select('id')) as Array<{ id: string }>;
    if (entries.length) {
      await trx(T.intervals()).where({ user_id: userId }).whereIn('entry_id', entries.map((e) => e.id)).delete();
      await trx(T.entries()).where({ user_id: userId, day_key: key }).delete();
    }
    await trx(T.absences()).where({ user_id: userId, day_key: key }).delete();
  });
}

/**
 * Re-Encryption-Hook für die DEK-Rotation (crypto/rotation.ts): liest alle Datensätze des Benutzers
 * innerhalb der Rotations-Transaktion, verschlüsselt sie mit dem neuen DEK und berechnet day_key neu.
 */
export const reencryptAllForUser: ReencryptAllForUser = async (trx, userId) => {
  const settings = (await trx(tbl('user_settings')).where({ user_id: userId }).first()) as { payload_enc: string } | undefined;
  if (settings) {
    const sAad = `user_settings:${userId}:settings`;
    const plain = await decryptForUser(userId, settings.payload_enc, sAad, trx);
    await trx(tbl('user_settings')).where({ user_id: userId }).update({ payload_enc: await encryptForUser(userId, plain, sAad, trx) });
  }
  const entries = (await trx(T.entries()).where({ user_id: userId }).select('*')) as EntryRow[];
  for (const e of entries) {
    const a = aad('work_entries', userId, e.id);
    const p = await decryptForUser<EntryPayload>(userId, e.payload_enc, a, trx);
    await trx(T.entries()).where({ user_id: userId, id: e.id }).update({
      payload_enc: await encryptForUser(userId, p, a, trx),
      day_key: await blindIndex(userId, p.date, 'day', trx),
    });
  }
  const intervals = (await trx(T.intervals()).where({ user_id: userId }).select('*')) as IntervalRow[];
  for (const iv of intervals) {
    const a = aad('work_intervals', userId, iv.id);
    const p = await decryptForUser<TimeRange>(userId, iv.payload_enc, a, trx);
    await trx(T.intervals()).where({ user_id: userId, id: iv.id }).update({ payload_enc: await encryptForUser(userId, p, a, trx) });
  }
  const absences = (await trx(T.absences()).where({ user_id: userId }).select('*')) as AbsenceRow[];
  for (const ab of absences) {
    const a = aad('absences', userId, ab.id);
    const p = await decryptForUser<AbsencePayload>(userId, ab.payload_enc, a, trx);
    await trx(T.absences()).where({ user_id: userId, id: ab.id }).update({
      payload_enc: await encryptForUser(userId, p, a, trx),
      day_key: await blindIndex(userId, p.date, 'day', trx),
    });
  }
};

registerReencryptHook(reencryptAllForUser);
