/** Optionale Funktionen: Standard der Organisation + Entscheidung des Benutzers (Einstellungen → Erweitert). */
import { resolveFeatures, type FeatureFlags, type FeaturesInfo } from '@azb/shared';
import { eq } from 'drizzle-orm';
import { appSettings, db } from '../db';
import { getUserSettings } from './settings';

export async function getOrgFeatures(): Promise<FeatureFlags> {
  const [r] = await db
    .select({ compTime: appSettings.featureCompTime, overtime: appSettings.featureOvertime })
    .from(appSettings)
    .where(eq(appSettings.id, 1))
    .limit(1);
  return { compTime: r ? Boolean(r.compTime) : true, overtime: r ? Boolean(r.overtime) : true };
}

export async function setOrgFeatures(f: FeatureFlags): Promise<FeatureFlags> {
  await db
    .update(appSettings)
    .set({ featureCompTime: f.compTime, featureOvertime: f.overtime, updatedAt: new Date() })
    .where(eq(appSettings.id, 1));
  return getOrgFeatures();
}

export async function getFeaturesFor(userId: number): Promise<FeaturesInfo> {
  const [org, settings] = await Promise.all([getOrgFeatures(), getUserSettings(userId)]);
  return { org, effective: resolveFeatures(org, settings) };
}
