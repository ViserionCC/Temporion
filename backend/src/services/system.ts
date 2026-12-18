/** Systemeinstellungen und -informationen (Admin). */
import { execFile } from 'node:child_process';
import type { SystemInfo, SystemSettings } from '@azb/shared';
import pkg from '../../package.json' with { type: 'json' };
import { getConfig } from '../config';
import { db, tbl } from '../db/knex';
import { getEncryptionStatus } from '../crypto/index';
import { countUsers } from './users';

export const APP_VERSION: string = (pkg as { version?: string }).version ?? '0.0.0';

export async function getAppSettingsRow(): Promise<{ admin_initialized: boolean; registration_enabled: boolean }> {
  const row = await db(tbl('app_settings')).where({ id: 1 }).first();
  return {
    admin_initialized: Boolean(row?.admin_initialized),
    registration_enabled: Boolean(row?.registration_enabled),
  };
}

export async function getSystemSettings(): Promise<SystemSettings> {
  const row = await getAppSettingsRow();
  return { registrationEnabled: row.registration_enabled };
}

export async function updateSystemSettings(input: SystemSettings): Promise<SystemSettings> {
  await db(tbl('app_settings')).where({ id: 1 }).update({ registration_enabled: input.registrationEnabled, updated_at: new Date() });
  return getSystemSettings();
}

let pythonCache: { at: number; ok: boolean } | null = null;

/** Prüft, ob PYTHON_BIN startbar ist (`--version`, Timeout 5 s, Ergebnis 60 s gecacht). */
export function checkPythonAvailable(): Promise<boolean> {
  if (pythonCache && Date.now() - pythonCache.at < 60_000) return Promise.resolve(pythonCache.ok);
  return new Promise((resolve) => {
    try {
      execFile(getConfig().PYTHON_BIN, ['--version'], { timeout: 5000, windowsHide: true }, (err, stdout, stderr) => {
        const ok = !err && /python\s+3/i.test(`${stdout}${stderr}`);
        pythonCache = { at: Date.now(), ok };
        resolve(ok);
      });
    } catch {
      pythonCache = { at: Date.now(), ok: false };
      resolve(false);
    }
  });
}

export async function getDbVersion(): Promise<string> {
  const [rows] = (await db.raw('SELECT VERSION() AS v')) as [Array<{ v: string }>];
  return String(rows[0]?.v ?? 'unbekannt');
}

export async function testDatabase(): Promise<{ ok: boolean; latencyMs: number; version: string }> {
  const start = process.hrtime.bigint();
  try {
    await db.raw('SELECT 1');
    const latencyMs = Number(process.hrtime.bigint() - start) / 1e6;
    return { ok: true, latencyMs: Math.round(latencyMs * 100) / 100, version: await getDbVersion() };
  } catch {
    const latencyMs = Number(process.hrtime.bigint() - start) / 1e6;
    return { ok: false, latencyMs: Math.round(latencyMs * 100) / 100, version: '' };
  }
}

export async function getSystemInfo(): Promise<SystemInfo> {
  const [pythonAvailable, dbVersion, userCount, encryption] = await Promise.all([
    checkPythonAvailable(),
    getDbVersion().catch(() => 'nicht erreichbar'),
    countUsers(),
    getEncryptionStatus(),
  ]);
  return {
    appVersion: APP_VERSION,
    nodeVersion: process.version,
    pythonAvailable,
    dbVersion,
    uptimeSeconds: Math.round(process.uptime()),
    userCount,
    encryption,
  };
}
