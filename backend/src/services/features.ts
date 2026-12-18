/** Optionale Funktionen: Standard der Organisation + Entscheidung des Benutzers (Einstellungen → Erweitert). */
import { resolveFeatures, type FeatureFlags, type FeaturesInfo } from '@azb/shared';
import { db, tbl } from '../db/knex';
import { getUserSettings } from './settings';

export async function getOrgFeatures(): Promise<FeatureFlags> {
  const r = await db(tbl('app_settings')).where({ id: 1 }).first('feature_comp_time', 'feature_overtime');
  return { compTime: r ? Boolean(r.feature_comp_time) : true, overtime: r ? Boolean(r.feature_overtime) : true };
}

export async function setOrgFeatures(f: FeatureFlags): Promise<FeatureFlags> {
  await db(tbl('app_settings')).where({ id: 1 }).update({
    feature_comp_time: f.compTime,
    feature_overtime: f.overtime,
    updated_at: new Date(),
  });
  return getOrgFeatures();
}

export async function getFeaturesFor(userId: number): Promise<FeaturesInfo> {
  const [org, settings] = await Promise.all([getOrgFeatures(), getUserSettings(userId)]);
  return { org, effective: resolveFeatures(org, settings) };
}
