/**
 * Test-Hilfe: minimaler Roh-SQL-Zugriff (knex-ähnliche Kurzschreibweise) auf Tabellen mit Präfix.
 * Bewusst unabhängig vom Drizzle-Schema, damit Sicherheitstests prüfen, was WIRKLICH in der
 * Datenbank steht (Spaltennamen in snake_case, Rohwerte 0/1).
 */
import { pool } from '../src/server/db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

class Query implements PromiseLike<Row[]> {
  private conds: string[] = [];
  private params: unknown[] = [];
  private cols: string[] | null = null;
  private order: string | null = null;
  private lim: number | null = null;
  private countAs: string | null = null;
  private single = false;

  constructor(private readonly table: string) {}

  where(a: Row | string, b?: unknown): this {
    if (typeof a === 'string') {
      this.conds.push('?? = ?');
      this.params.push(a, b);
    } else {
      for (const [k, v] of Object.entries(a)) {
        this.conds.push('?? = ?');
        this.params.push(k, v);
      }
    }
    return this;
  }
  whereIn(col: string, values: unknown[]): this {
    if (!values.length) this.conds.push('1 = 0');
    else {
      this.conds.push('?? IN (?)');
      this.params.push(col, values);
    }
    return this;
  }
  select(...cols: string[]): this {
    this.cols = cols;
    return this;
  }
  orderBy(col: string, dir: 'asc' | 'desc' = 'asc'): this {
    this.order = `${pool.escapeId(col)} ${dir.toUpperCase() === 'DESC' ? 'DESC' : 'ASC'}`;
    return this;
  }
  limit(n: number): this {
    this.lim = n;
    return this;
  }
  count(spec: Record<string, string>): this {
    this.countAs = Object.keys(spec)[0]!;
    return this;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  first(...cols: string[]): Promise<any> {
    if (cols.length) this.cols = cols;
    this.single = true;
    this.lim = 1;
    return this.run().then((rows) => rows[0]);
  }

  private where_(): string {
    return this.conds.length ? ` WHERE ${this.conds.join(' AND ')}` : '';
  }

  private async run(): Promise<Row[]> {
    const select = this.countAs ? `COUNT(*) AS ${pool.escapeId(this.countAs)}` : this.cols ? this.cols.map((c) => (c === '*' ? '*' : pool.escapeId(c))).join(', ') : '*';
    const sql = `SELECT ${select} FROM ?? ${this.where_()}${this.order ? ` ORDER BY ${this.order}` : ''}${this.lim !== null ? ` LIMIT ${this.lim}` : ''}`;
    const [rows] = await pool.query(sql.replace('?? ', '?? '), [this.table, ...this.params]);
    return (rows as Row[]).map((r) => (this.countAs ? { [this.countAs]: Number(r[this.countAs]) } : r));
  }

  async insert(data: Row | Row[]): Promise<number[]> {
    const rows = Array.isArray(data) ? data : [data];
    let id = 0;
    for (const row of rows) {
      const [res] = await pool.query('INSERT INTO ?? SET ?', [this.table, row]);
      id = Number((res as { insertId: number }).insertId);
    }
    return [id];
  }
  async update(data: Row): Promise<number> {
    const [res] = await pool.query(`UPDATE ?? SET ?${this.where_()}`, [this.table, data, ...this.params]);
    return Number((res as { affectedRows: number }).affectedRows);
  }
  async del(): Promise<number> {
    const [res] = await pool.query(`DELETE FROM ??${this.where_()}`, [this.table, ...this.params]);
    return Number((res as { affectedRows: number }).affectedRows);
  }
  delete = this.del;

  then<A = Row[], B = never>(ok?: ((v: Row[]) => A | PromiseLike<A>) | null, err?: ((e: unknown) => B | PromiseLike<B>) | null): Promise<A | B> {
    return this.run().then(ok, err);
  }
}

/** `raw(tbl('users')).where({ id: 1 }).first()` */
export const raw = (table: string) => new Query(table);

/** Beliebiges SQL (nur Lesen/Aufräumen in Tests). */
export async function rawSql(sql: string, params: unknown[] = []): Promise<Row[]> {
  const [rows] = await pool.query(sql, params);
  return rows as Row[];
}
