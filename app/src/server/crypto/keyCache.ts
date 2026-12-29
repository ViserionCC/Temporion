/**
 * In-Memory-Cache für abgeleitete Benutzerschlüssel (nicht den DEK selbst).
 * TTL 5 Minuten, maximal 1000 Einträge (LRU-artig über Einfügereihenfolge der Map).
 * Wird bei createUserKey, deleteUserKeys, DEK-Rotation und Master-Key-Rotation invalidiert.
 */
export interface UserKeys {
  version: number;
  encKey: Buffer;
  idxKey: Buffer;
}

export const CACHE_TTL_MS = 5 * 60 * 1000;
export const CACHE_MAX_ENTRIES = 1000;

const keys = new Map<string, { value: UserKeys; expires: number }>();
const active = new Map<number, { version: number; expires: number }>();

function wipe(k: UserKeys): void {
  k.encKey.fill(0);
  k.idxKey.fill(0);
}

function evictIfNeeded(): void {
  while (keys.size >= CACHE_MAX_ENTRIES) {
    const oldest = keys.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    const e = keys.get(oldest);
    keys.delete(oldest);
    if (e) wipe(e.value);
  }
  while (active.size >= CACHE_MAX_ENTRIES) {
    const oldest = active.keys().next().value as number | undefined;
    if (oldest === undefined) break;
    active.delete(oldest);
  }
}

export function getCachedKeys(userId: number, version: number): UserKeys | undefined {
  const id = `${userId}:${version}`;
  const e = keys.get(id);
  if (!e) return undefined;
  if (e.expires < Date.now()) {
    keys.delete(id);
    wipe(e.value);
    return undefined;
  }
  keys.delete(id); // LRU: ans Ende verschieben
  keys.set(id, e);
  return e.value;
}

export function setCachedKeys(userId: number, value: UserKeys): void {
  const id = `${userId}:${value.version}`;
  const prev = keys.get(id);
  if (prev) keys.delete(id);
  evictIfNeeded();
  keys.set(id, { value, expires: Date.now() + CACHE_TTL_MS });
}

export function getCachedActiveVersion(userId: number): number | undefined {
  const e = active.get(userId);
  if (!e) return undefined;
  if (e.expires < Date.now()) {
    active.delete(userId);
    return undefined;
  }
  return e.version;
}

export function setCachedActiveVersion(userId: number, version: number): void {
  active.delete(userId);
  evictIfNeeded();
  active.set(userId, { version, expires: Date.now() + CACHE_TTL_MS });
}

export function invalidateUser(userId: number): void {
  active.delete(userId);
  const prefix = `${userId}:`;
  for (const [id, e] of keys) {
    if (id.startsWith(prefix)) {
      keys.delete(id);
      wipe(e.value);
    }
  }
}

export function clearKeyCache(): void {
  for (const e of keys.values()) wipe(e.value);
  keys.clear();
  active.clear();
}

export function keyCacheSize(): number {
  return keys.size;
}
