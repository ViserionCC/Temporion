import { createFileRoute } from '@tanstack/react-router';
import { spawnSync } from 'node:child_process';
import { hash } from '@node-rs/argon2';
import mysql from 'mysql2/promise';

const h = async ({ request }: { request: Request }) => {
  const out: Record<string, unknown> = { url: request.url, xff: request.headers.get('x-forwarded-for') };
  out.argon = (await hash('x')).slice(0, 14);
  const c = await mysql.createConnection({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME });
  const [rows] = await c.query('SELECT 1 AS one');
  await c.end();
  out.db = rows;
  out.py = spawnSync(process.env.PYTHON_BIN || 'python', ['-c', 'import openpyxl;print(openpyxl.__version__)'], { encoding: 'utf8' }).stdout.trim();
  const r = request as unknown as { ip?: string; runtime?: { node?: { req?: { socket?: { remoteAddress?: string } } } } };
  out.ip = r.ip; out.sock = r.runtime?.node?.req?.socket?.remoteAddress; out.keys = Object.keys(request as object);
  out.cwd = process.cwd();
  return Response.json(out);
};
export const Route = createFileRoute('/api/$')({ server: { handlers: { GET: h, POST: h } } });
