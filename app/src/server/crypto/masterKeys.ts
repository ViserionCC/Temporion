/**
 * Laden und Validieren der Master Keys (KEK) aus der Konfiguration.
 * Schlüsselmaterial wird nie geloggt und erscheint in keiner Fehlermeldung.
 */
import { getConfig } from '../config';
import { CryptoConfigError } from './errors';
import { HKDF_INFO, KEY_BYTES, hkdf } from './primitives';

export interface MasterKeyEntry {
  id: string;
  key: Buffer;
  /** HKDF(master, "azb-system-enc") */
  systemEncKey: Buffer;
  /** HKDF(master, "azb-system-idx") */
  systemIdxKey: Buffer;
}

export interface MasterKeyRing {
  activeId: string;
  active: MasterKeyEntry;
  /** alle bekannten Keys (aktiv + frühere), nach id */
  byId: Map<string, MasterKeyEntry>;
  previousIds: string[];
}

export const KEY_ID_PATTERN = /^[a-zA-Z0-9_-]{1,32}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Dekodiert einen Base64-Master-Key und prüft auf genau 32 Byte. */
export function decodeMasterKey(value: string, label: string): Buffer {
  const v = value.trim();
  if (!v) throw new CryptoConfigError(`${label} ist leer. Erzeugen mit: npm run genkey`);
  if (!BASE64.test(v)) {
    throw new CryptoConfigError(`${label} ist kein gültiges Base64. Erzeugen mit: npm run genkey`);
  }
  const buf = Buffer.from(v, 'base64');
  if (buf.length !== KEY_BYTES) {
    throw new CryptoConfigError(
      `${label} muss genau ${KEY_BYTES} Byte lang sein (Base64 mit 44 Zeichen), hat aber ${buf.length} Byte. Erzeugen mit: npm run genkey`,
    );
  }
  return buf;
}

function entry(id: string, key: Buffer): MasterKeyEntry {
  return { id, key, systemEncKey: hkdf(key, HKDF_INFO.systemEnc), systemIdxKey: hkdf(key, HKDF_INFO.systemIdx) };
}

/** Parst `id:base64,id:base64` (Leerzeichen/Leereinträge werden ignoriert). */
export function parsePreviousKeys(value: string): Array<{ id: string; key: Buffer }> {
  const out: Array<{ id: string; key: Buffer }> = [];
  for (const raw of value.split(',')) {
    const item = raw.trim();
    if (!item) continue;
    const idx = item.indexOf(':');
    if (idx <= 0) throw new CryptoConfigError('MASTER_KEYS_PREVIOUS hat ein ungültiges Format (erwartet "id:base64,id:base64").');
    const id = item.slice(0, idx).trim();
    if (!KEY_ID_PATTERN.test(id)) {
      throw new CryptoConfigError('MASTER_KEYS_PREVIOUS enthält eine ungültige Schlüssel-ID (erlaubt: a-z, A-Z, 0-9, _ und -, max. 32 Zeichen).');
    }
    out.push({ id, key: decodeMasterKey(item.slice(idx + 1), `MASTER_KEYS_PREVIOUS (ID "${id}")`) });
  }
  return out;
}

let ring: MasterKeyRing | null = null;

/** Baut den Schlüsselring aus der Konfiguration (gecacht). Wirft CryptoConfigError bei Fehlern. */
export function getMasterKeyRing(): MasterKeyRing {
  if (ring) return ring;
  const cfg = getConfig();
  const activeId = cfg.MASTER_KEY_ID;
  if (!KEY_ID_PATTERN.test(activeId)) throw new CryptoConfigError('MASTER_KEY_ID ist ungültig.');
  const active = entry(activeId, decodeMasterKey(cfg.MASTER_KEY, 'MASTER_KEY'));
  const byId = new Map<string, MasterKeyEntry>([[activeId, active]]);
  const previousIds: string[] = [];
  for (const p of parsePreviousKeys(cfg.MASTER_KEYS_PREVIOUS)) {
    const existing = byId.get(p.id);
    if (existing) {
      if (!existing.key.equals(p.key)) {
        throw new CryptoConfigError(`Schlüssel-ID "${p.id}" ist mehrfach mit unterschiedlichen Schlüsseln konfiguriert.`);
      }
      continue;
    }
    byId.set(p.id, entry(p.id, p.key));
    previousIds.push(p.id);
  }
  ring = { activeId, active, byId, previousIds };
  return ring;
}

export function getMasterKey(id: string): MasterKeyEntry | undefined {
  return getMasterKeyRing().byId.get(id);
}

/** Nur für Tests / nach Konfigurationsänderung. */
export function resetMasterKeyRing(): void {
  ring = null;
}
