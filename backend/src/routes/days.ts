/** /api/days – Tage lesen/speichern/löschen. Zugriff ausschließlich auf eigene Daten (req.user.id). */
import { Router } from 'express';
import { z } from 'zod';
import { buildDaySummaries, diffDays, todayInTimeZone, type DayInput, type DaySummary } from '@azb/shared';
import { deleteDay, getDayRecord, isEmptyDayInput, listDayRecords, upsertDay } from '../services/days';
import { getUserSettings } from '../services/settings';
import { getFeaturesFor } from '../services/features';
import { Errors } from '../errors';
import { dateParam, dayInputSchema, isoDate } from '../validation';

export const daysRouter = Router();

const MAX_RANGE_DAYS = 400;

const rangeQuery = z.object({ from: isoDate, to: isoDate });

daysRouter.get('/', async (req, res) => {
  const { from, to } = rangeQuery.parse(req.query);
  if (from > to) throw Errors.validation('Das Startdatum muss vor dem Enddatum liegen.');
  if (diffDays(from, to) + 1 > MAX_RANGE_DAYS) throw Errors.validation(`Der Zeitraum darf höchstens ${MAX_RANGE_DAYS} Tage umfassen.`);
  const userId = req.user!.id;
  const [records, settings] = await Promise.all([listDayRecords(userId, from, to), getUserSettings(userId)]);
  const summaries: DaySummary[] = buildDaySummaries(from, to, records, settings, todayInTimeZone(settings.timezone));
  res.json(summaries);
});

async function summaryFor(userId: number, date: string): Promise<DaySummary> {
  const [record, settings] = await Promise.all([getDayRecord(userId, date), getUserSettings(userId)]);
  return buildDaySummaries(date, date, record ? [record] : [], settings, todayInTimeZone(settings.timezone))[0];
}

daysRouter.get('/:date', async (req, res) => {
  const { date } = dateParam.parse(req.params);
  res.json(await summaryFor(req.user!.id, date));
});

daysRouter.put('/:date', async (req, res) => {
  const { date } = dateParam.parse(req.params);
  const input = dayInputSchema.parse(req.body) as DayInput;
  const userId = req.user!.id;
  if (input.absence?.type === 'comp_time') {
    // Neuer Zeitausgleich nur, wenn die Funktion aktiv ist; ein bereits gespeicherter Eintrag bleibt bearbeitbar.
    const [features, existing] = await Promise.all([getFeaturesFor(userId), getDayRecord(userId, date)]);
    if (!features.effective.compTime && existing?.absence?.type !== 'comp_time') {
      throw Errors.validation('Zeitausgleich ist deaktiviert. Sie können ihn unter Einstellungen → Erweitert einschalten.');
    }
  }
  if (isEmptyDayInput(input)) {
    // Leerer Tag → Eintrag entfernen
    await deleteDay(userId, date);
  } else {
    await upsertDay(userId, date, input);
  }
  res.json(await summaryFor(userId, date));
});

daysRouter.delete('/:date', async (req, res) => {
  const { date } = dateParam.parse(req.params);
  await deleteDay(req.user!.id, date);
  res.status(204).end();
});
