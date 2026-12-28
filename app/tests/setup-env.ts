/**
 * Testumgebung: lädt ../.env und erzwingt ein eigenes Tabellenpräfix, damit Tests
 * NIEMALS Produktivtabellen berühren. Tests räumen nur Tabellen mit Präfix "test_" auf.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const envFile = resolve(import.meta.dirname, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
process.env.NODE_ENV = 'test';
process.env.DB_TABLE_PREFIX = 'test_';
process.env.LOG_LEVEL = 'silent';
process.env.APP_ORIGIN = 'http://localhost:5173';
if (!process.env.MASTER_KEY) process.env.MASTER_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.MASTER_KEY_ID = process.env.MASTER_KEY_ID || 'k1';
