/**
 * Visra v1.2.0 — Embedded DuckDB + Parquet Analytical Lakehouse with Row-Level Markings (src/lakehouse/index.ts).
 *
 * Security boundaries (fail-closed):
 * - If `@duckdb/node-api` is missing or `VISRA_LAKEHOUSE_DIR` is unset, lakehouse stays disabled (503).
 * - Export writes an atomic `.meta.json` sidecar manifest inside `VISRA_LAKEHOUSE_DIR` recording
 *   optional row-level marking columns (`markingColumns`: `{ column, attrName }[]`) and `visibleColumns`.
 * - Operators (`admin` / `visra_operator`) can query all files and rows.
 * - Non-operator callers can ONLY list/query Parquet files that carry a non-empty `markingColumns`
 *   manifest; unmarked files return `403 FORBIDDEN`. Every `read_parquet('...')` call is rewritten
 *   to a pre-filtered subquery `(SELECT <visibleCols> FROM read_parquet('<path>') WHERE "<markCol>" = '<attr>')`
 *   BEFORE user SELECT / WHERE / GROUP BY / COUNT(*) runs, preventing cross-marking row leakage.
 * - Read queries run inside an ephemeral in-memory DuckDB instance configured with:
 *     `allowed_directories = [rootReal]`, `enable_external_access = false`,
 *     `autoinstall_known_extensions = false`, `autoload_known_extensions = false`,
 *     `lock_configuration = true`.
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  err,
  isValidIdentifier,
  ok,
  type JsonObject,
  type JsonValue,
  type Result,
} from '../contract/index.js';

export const DEFAULT_LAKEHOUSE_LIMIT = 100;
export const MAX_LAKEHOUSE_LIMIT = 500;
export const MAX_LAKEHOUSE_EXPORT_ROWS = 50_000;
export const MAX_LAKEHOUSE_COLUMNS = 200;
export const INTERNAL_MARKING_PREFIX = 'visra_mark_';

export interface LakehousePrincipal {
  readonly roles: readonly string[];
  readonly attributes: Readonly<Record<string, string>>;
}

export interface LakehouseMarkingColumn {
  readonly column: string;
  readonly attrName: string;
}

export interface ParquetManifest {
  readonly fileName: string;
  readonly markingColumns: readonly LakehouseMarkingColumn[];
  readonly visibleColumns: readonly string[];
  readonly rowCount: number;
  readonly createdAtIso: string;
}

export interface ParquetFileInfo {
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly updatedAtIso: string;
  readonly rowMarked: boolean;
  readonly visibleColumns?: readonly string[];
}

export interface LakehouseQueryResult {
  readonly rows: readonly JsonObject[];
  readonly rowCount: number;
  readonly truncated: boolean;
  readonly appliedLimit: number;
  readonly engineVersion: string;
  readonly rowLevelFiltered: boolean;
}

export interface LakehouseExportResult {
  readonly fileName: string;
  readonly rowCount: number;
  readonly sizeBytes: number;
  readonly columns: readonly string[];
  readonly rowMarked: boolean;
}

export interface DuckDbLakehouseStatus {
  readonly enabled: boolean;
  readonly available: boolean;
  readonly engineVersion: string | null;
}

interface DuckDbPreparedLike {
  bindNull(index: number): void;
  bindBoolean(index: number, value: boolean): void;
  bindDouble(index: number, value: number): void;
  bindVarchar(index: number, value: string): void;
  run(): Promise<unknown>;
}

interface DuckDbReaderLike {
  getRowObjects(): Record<string, unknown>[];
}

interface DuckDbConnectionLike {
  run(sql: string): Promise<unknown>;
  runAndReadAll(sql: string): Promise<DuckDbReaderLike>;
  prepare(sql: string): Promise<DuckDbPreparedLike>;
  closeSync(): void;
}

interface DuckDbInstanceLike {
  connect(): Promise<DuckDbConnectionLike>;
  closeSync(): void;
}

interface DuckDbModuleLike {
  DuckDBInstance: {
    create(path: string, options?: Record<string, string>): Promise<DuckDbInstanceLike>;
  };
}

const BANNED_LAKEHOUSE_KEYWORDS =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|COPY|ATTACH|DETACH|PRAGMA|INSTALL|LOAD|EXPORT|IMPORT|CALL|SET|RESET|VACUUM|CHECKPOINT|USE|READ_CSV|READ_CSV_AUTO|READ_JSON|READ_JSON_AUTO|READ_TEXT|READ_BLOB|READ_PARQUET_META|GLOB|GETENV|CURRENT_SETTING|HTTPFS|INFORMATION_SCHEMA|PG_CATALOG|SECRET)\b/i;

const BANNED_LAKEHOUSE_PREFIXES = /\b(DUCKDB_|PRAGMA_|SQLITE_)[A-Z0-9_]*/i;
const PARQUET_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}\.parquet$/;

function isOperatorPrincipal(principal: LakehousePrincipal | undefined): boolean {
  if (!principal) return true;
  return principal.roles.includes('admin') || principal.roles.includes('visra_operator');
}

export function resolveLakehouseDirFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): Result<string | undefined> {
  const raw = env['VISRA_LAKEHOUSE_DIR'];
  if (!raw || !raw.trim()) {
    return ok(undefined);
  }
  if (raw.includes('\0')) {
    return err('INVALID_PARAMS', 'VISRA_LAKEHOUSE_DIR must not contain null bytes');
  }
  return ok(path.resolve(raw.trim()));
}

export function isValidParquetFileName(name: string): boolean {
  if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) {
    return false;
  }
  return PARQUET_NAME_REGEX.test(name);
}

function escapeSqlLiteral(value: string): string {
  return value.replaceAll("'", "''");
}

function isInsideRoot(rootReal: string, candidate: string): boolean {
  return candidate.startsWith(rootReal + path.sep);
}

export function normalizeDuckDbValue(value: unknown): JsonValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') {
    const asNum = Number(value);
    if (
      value >= BigInt(Number.MIN_SAFE_INTEGER) &&
      value <= BigInt(Number.MAX_SAFE_INTEGER) &&
      Number.isSafeInteger(asNum)
    ) {
      return asNum;
    }
    return value.toString();
  }
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return Buffer.from(value).toString('base64');
  if (Array.isArray(value)) return value.map((item) => normalizeDuckDbValue(item));
  if (typeof value === 'object') {
    const str = String(value);
    if (str !== '[object Object]') {
      return str;
    }
    const out: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = normalizeDuckDbValue(v);
    }
    return out;
  }
  return String(value);
}

function normalizeRow(row: Record<string, unknown>): JsonObject {
  const out: Record<string, JsonValue> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = normalizeDuckDbValue(v);
  }
  return out;
}

type ColumnKind = 'BOOLEAN' | 'DOUBLE' | 'VARCHAR';

function inferColumnKinds(
  headers: readonly string[],
  rows: readonly Readonly<Record<string, unknown>>[],
): readonly ColumnKind[] {
  return headers.map((col) => {
    let sawBool = false;
    let sawNum = false;
    let sawOther = false;
    for (const row of rows) {
      const v = row[col];
      if (v === null || v === undefined) continue;
      if (typeof v === 'boolean') sawBool = true;
      else if (typeof v === 'number' && Number.isFinite(v)) sawNum = true;
      else sawOther = true;
      if (sawOther || (sawBool && sawNum)) return 'VARCHAR';
    }
    if (sawBool && !sawNum) return 'BOOLEAN';
    if (sawNum && !sawBool) return 'DOUBLE';
    return 'VARCHAR';
  });
}

async function resolveSafeParquetPath(
  rootReal: string,
  fileName: string,
  mustExist: boolean,
): Promise<Result<string>> {
  if (!isValidParquetFileName(fileName)) {
    return err(
      'INVALID_PARAMS',
      `Invalid parquet file name "${fileName}". Use a plain basename ending in .parquet (no paths or "..").`,
    );
  }
  const candidate = path.resolve(rootReal, fileName);
  if (!isInsideRoot(rootReal, candidate)) {
    return err('FORBIDDEN', `Parquet path escapes VISRA_LAKEHOUSE_DIR: "${fileName}"`);
  }
  if (mustExist) {
    try {
      const real = await fs.realpath(candidate);
      if (!isInsideRoot(rootReal, real)) {
        return err('FORBIDDEN', `Parquet symlink escapes VISRA_LAKEHOUSE_DIR: "${fileName}"`);
      }
      const stat = await fs.stat(real);
      if (!stat.isFile()) {
        return err('TARGET_NOT_FOUND', `Parquet file "${fileName}" not found`);
      }
      return ok(real);
    } catch {
      return err('TARGET_NOT_FOUND', `Parquet file "${fileName}" not found`);
    }
  }
  try {
    const lstat = await fs.lstat(candidate);
    if (lstat.isSymbolicLink()) {
      return err('FORBIDDEN', `Refusing to write through symlink "${fileName}"`);
    }
  } catch {
    // Target does not exist yet — safe to write.
  }
  return ok(candidate);
}

async function readManifestSafe(rootReal: string, fileName: string): Promise<ParquetManifest | null> {
  if (!isValidParquetFileName(fileName)) return null;
  const manifestPath = path.resolve(rootReal, `${fileName}.meta.json`);
  if (!isInsideRoot(rootReal, manifestPath)) return null;
  try {
    const lstat = await fs.lstat(manifestPath);
    if (lstat.isSymbolicLink() || !lstat.isFile()) return null;
    const raw = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as Partial<ParquetManifest>;
    if (!Array.isArray(raw.markingColumns) || !Array.isArray(raw.visibleColumns)) return null;
    const markingColumns: LakehouseMarkingColumn[] = [];
    for (const m of raw.markingColumns) {
      if (!m || typeof m.column !== 'string' || typeof m.attrName !== 'string') return null;
      if (!isValidIdentifier(m.column) || !isValidIdentifier(m.attrName)) return null;
      markingColumns.push({ column: m.column, attrName: m.attrName });
    }
    const visibleColumns: string[] = [];
    for (const v of raw.visibleColumns) {
      if (typeof v !== 'string' || !isValidIdentifier(v)) return null;
      visibleColumns.push(v);
    }
    return {
      fileName,
      markingColumns,
      visibleColumns,
      rowCount: Number(raw.rowCount ?? 0),
      createdAtIso: typeof raw.createdAtIso === 'string' ? raw.createdAtIso : '',
    };
  } catch {
    return null;
  }
}

function buildMarkedSubquery(
  realPath: string,
  manifest: ParquetManifest,
  principal: LakehousePrincipal,
): Result<string> {
  if (manifest.markingColumns.length === 0) {
    return err('FORBIDDEN', 'Parquet file lacks row-level markings; operator role required');
  }
  if (manifest.visibleColumns.length === 0) {
    return err('FORBIDDEN', 'Parquet file has no visible columns configured');
  }
  const predicates: string[] = [];
  for (const mc of manifest.markingColumns) {
    const attrVal = principal.attributes[mc.attrName];
    if (typeof attrVal !== 'string' || attrVal.length === 0) {
      return err('FORBIDDEN', 'Caller lacks required visibility attributes for this Parquet file');
    }
    predicates.push(`"${mc.column}" = '${escapeSqlLiteral(attrVal)}'`);
  }
  const colsSql = manifest.visibleColumns.map((c) => `"${c}"`).join(', ');
  return ok(
    `(SELECT ${colsSql} FROM read_parquet('${escapeSqlLiteral(realPath)}') WHERE ${predicates.join(' AND ')})`,
  );
}

/**
 * Validates read-only DuckDB SQL and rewrites every `read_parquet('<basename>.parquet')`
 * call to its verified canonical path strictly inside `rootReal`.
 * When `principal` is a non-operator, enforces fail-closed row-level marking pre-filtering.
 */
export async function validateSafeLakehouseSql(
  sql: string,
  rootReal: string,
  principal?: LakehousePrincipal,
): Promise<Result<{ readonly sql: string; readonly rowLevelFiltered: boolean }>> {
  if (typeof sql !== 'string') {
    return err('INVALID_PARAMS', 'sql must be a string');
  }
  const trimmed = sql.trim().replace(/;$/, '').trim();
  if (!trimmed) {
    return err('SQL_PITFALL_REJECTED', 'Lakehouse SQL must be non-empty');
  }
  if (trimmed.length > 8000) {
    return err('QUERY_LIMIT_EXCEEDED', 'Lakehouse SQL exceeds 8000 character limit');
  }
  if (!/^(SELECT|WITH)\b/i.test(trimmed)) {
    return err('SQL_PITFALL_REJECTED', 'Lakehouse SQL must start with SELECT or WITH');
  }
  if (trimmed.includes(';')) {
    return err('SQL_PITFALL_REJECTED', 'Semicolons are forbidden inside lakehouse SQL');
  }
  if (/--|\/\*/.test(trimmed)) {
    return err('SQL_PITFALL_REJECTED', 'SQL comments are forbidden inside lakehouse SQL');
  }
  if (trimmed.includes('://')) {
    return err('FORBIDDEN', 'Remote URIs are forbidden inside lakehouse SQL');
  }
  if (BANNED_LAKEHOUSE_KEYWORDS.test(trimmed) || BANNED_LAKEHOUSE_PREFIXES.test(trimmed)) {
    return err('SQL_PITFALL_REJECTED', 'Lakehouse SQL contains forbidden DDL/DML, pragma, or external-reader token');
  }

  const totalRefs = Array.from(trimmed.matchAll(/\bread_parquet\b/gi)).length;
  const callRegex = /\bread_parquet\s*\(\s*'([^']*)'\s*\)/gi;
  const matches = Array.from(trimmed.matchAll(callRegex));
  if (matches.length !== totalRefs) {
    return err(
      'SQL_PITFALL_REJECTED',
      "Every read_parquet(...) call must take a single single-quoted basename literal, e.g. read_parquet('shipments.parquet')",
    );
  }

  const operator = isOperatorPrincipal(principal);
  let rowLevelFiltered = false;
  let rewritten = trimmed;

  // Replace from end to start so match indices remain valid.
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const m = matches[i]!;
    const rawName = m[1] ?? '';
    const resolved = await resolveSafeParquetPath(rootReal, rawName, true);
    if (!resolved.ok) return resolved;

    let replacement = `read_parquet('${escapeSqlLiteral(resolved.value)}')`;
    if (!operator && principal) {
      const manifest = await readManifestSafe(rootReal, rawName);
      if (!manifest || manifest.markingColumns.length === 0) {
        return err('FORBIDDEN', `Parquet file "${rawName}" has no row-level markings; operator role required`);
      }
      const subRes = buildMarkedSubquery(resolved.value, manifest, principal);
      if (!subRes.ok) return subRes;
      replacement = subRes.value;
      rowLevelFiltered = true;
    }

    const idx = m.index ?? 0;
    rewritten = rewritten.slice(0, idx) + replacement + rewritten.slice(idx + m[0].length);
  }

  return ok({ sql: rewritten, rowLevelFiltered });
}

export class DuckDbLakehouse {
  private readonly rootDir: string;
  private readonly maxRows: number;
  private modulePromise: Promise<DuckDbModuleLike | null> | null = null;
  private cachedVersion: string | null = null;

  constructor(args: { readonly rootDir: string; readonly maxRows?: number }) {
    this.rootDir = path.resolve(args.rootDir);
    this.maxRows = Math.max(1, Math.min(MAX_LAKEHOUSE_LIMIT, args.maxRows ?? MAX_LAKEHOUSE_LIMIT));
  }

  public getRootDir(): string {
    return this.rootDir;
  }

  private async loadModule(): Promise<DuckDbModuleLike | null> {
    if (!this.modulePromise) {
      this.modulePromise = (async () => {
        try {
          const spec = '@duckdb/node-api';
          const mod = (await import(spec)) as Partial<DuckDbModuleLike>;
          if (!mod.DuckDBInstance || typeof mod.DuckDBInstance.create !== 'function') {
            return null;
          }
          return mod as DuckDbModuleLike;
        } catch {
          return null;
        }
      })();
    }
    return this.modulePromise;
  }

  public async isAvailable(): Promise<boolean> {
    return (await this.loadModule()) !== null;
  }

  public async getStatus(): Promise<DuckDbLakehouseStatus> {
    const mod = await this.loadModule();
    if (!mod) {
      return { enabled: true, available: false, engineVersion: null };
    }
    if (!this.cachedVersion) {
      let inst: DuckDbInstanceLike | null = null;
      let conn: DuckDbConnectionLike | null = null;
      try {
        inst = await mod.DuckDBInstance.create(':memory:', {
          autoinstall_known_extensions: 'false',
          autoload_known_extensions: 'false',
        });
        conn = await inst.connect();
        const r = await conn.runAndReadAll('SELECT version() AS ver');
        const row = r.getRowObjects()[0];
        this.cachedVersion = typeof row?.['ver'] === 'string' ? row['ver'] : 'unknown';
      } catch {
        this.cachedVersion = null;
      } finally {
        conn?.closeSync();
        inst?.closeSync();
      }
    }
    return { enabled: true, available: true, engineVersion: this.cachedVersion };
  }

  private async ensureRootReal(): Promise<string> {
    await fs.mkdir(this.rootDir, { recursive: true });
    return fs.realpath(this.rootDir);
  }

  public async listParquetFiles(principal?: LakehousePrincipal): Promise<Result<readonly ParquetFileInfo[]>> {
    try {
      const rootReal = await this.ensureRootReal();
      const operator = isOperatorPrincipal(principal);
      const entries = await fs.readdir(rootReal, { withFileTypes: true });
      const files: ParquetFileInfo[] = [];
      for (const entry of entries) {
        if (!entry.name.endsWith('.parquet') || !isValidParquetFileName(entry.name)) continue;
        if (entry.isSymbolicLink()) {
          const real = await fs.realpath(path.join(rootReal, entry.name)).catch(() => null);
          if (!real || !isInsideRoot(rootReal, real)) continue;
        } else if (!entry.isFile()) {
          continue;
        }
        const manifest = await readManifestSafe(rootReal, entry.name);
        const rowMarked = Boolean(manifest && manifest.markingColumns.length > 0);
        if (!operator && principal) {
          if (!manifest || !rowMarked) continue;
          const hasAllAttrs = manifest.markingColumns.every(
            (mc) => typeof principal.attributes[mc.attrName] === 'string' && principal.attributes[mc.attrName]!.length > 0,
          );
          if (!hasAllAttrs) continue;
        }
        const stat = await fs.stat(path.join(rootReal, entry.name));
        if (!stat.isFile()) continue;
        files.push({
          fileName: entry.name,
          sizeBytes: stat.size,
          updatedAtIso: stat.mtime.toISOString(),
          rowMarked,
          ...(manifest ? { visibleColumns: manifest.visibleColumns } : {}),
        });
      }
      files.sort((a, b) => a.fileName.localeCompare(b.fileName));
      return ok(files);
    } catch (e) {
      return err('INVALID_PARAMS', e instanceof Error ? e.message : String(e));
    }
  }

  public async exportRowsToParquet(args: {
    readonly fileName: string;
    readonly headers: readonly string[];
    readonly rows: readonly Readonly<Record<string, unknown>>[];
    readonly markingColumns?: readonly string[];
    readonly staticMarkings?: Readonly<Record<string, string>>;
  }): Promise<Result<LakehouseExportResult>> {
    const mod = await this.loadModule();
    if (!mod) {
      return err('MISSING_POLICY', 'DuckDB native module (@duckdb/node-api) is not installed');
    }
    if (args.headers.length === 0 || args.headers.length > MAX_LAKEHOUSE_COLUMNS) {
      return err('INVALID_PARAMS', `headers must contain 1..${MAX_LAKEHOUSE_COLUMNS} columns`);
    }
    for (const h of args.headers) {
      if (!isValidIdentifier(h)) {
        return err('INVALID_IDENTIFIER', `Invalid parquet column identifier "${h}"`);
      }
    }
    if (args.rows.length > MAX_LAKEHOUSE_EXPORT_ROWS) {
      return err('QUERY_LIMIT_EXCEEDED', `Export exceeds ${MAX_LAKEHOUSE_EXPORT_ROWS} rows ceiling`);
    }

    const markDefs: LakehouseMarkingColumn[] = [];
    const internalCols: string[] = [];
    const staticMarkEntries = Object.entries(args.staticMarkings ?? {});
    for (const [attrName, val] of staticMarkEntries) {
      if (!isValidIdentifier(attrName) || typeof val !== 'string' || !val.length) {
        return err('INVALID_IDENTIFIER', `Invalid static marking "${attrName}"`);
      }
      const col = `${INTERNAL_MARKING_PREFIX}${attrName}`;
      if (!isValidIdentifier(col)) {
        return err('INVALID_IDENTIFIER', `Invalid internal marking column "${col}"`);
      }
      internalCols.push(col);
      markDefs.push({ column: col, attrName });
    }
    for (const mc of args.markingColumns ?? []) {
      if (!isValidIdentifier(mc) || !args.headers.includes(mc)) {
        return err('INVALID_IDENTIFIER', `Marking column "${mc}" must exist in headers`);
      }
      if (!markDefs.some((d) => d.column === mc)) {
        markDefs.push({ column: mc, attrName: mc });
      }
    }

    const allHeaders = [...args.headers, ...internalCols];
    if (allHeaders.length > MAX_LAKEHOUSE_COLUMNS) {
      return err('INVALID_PARAMS', `Total columns including markings exceed ${MAX_LAKEHOUSE_COLUMNS}`);
    }
    const enrichedRows = internalCols.length === 0
      ? args.rows
      : args.rows.map((row) => {
          const copy: Record<string, unknown> = { ...row };
          for (const [attrName, val] of staticMarkEntries) {
            copy[`${INTERNAL_MARKING_PREFIX}${attrName}`] = val;
          }
          return copy;
        });

    const rootReal = await this.ensureRootReal();
    const targetRes = await resolveSafeParquetPath(rootReal, args.fileName, false);
    if (!targetRes.ok) return targetRes;

    const targetPath = targetRes.value;
    const tempPath = path.join(rootReal, `.tmp-${randomUUID()}.parquet`);
    const manifestPath = path.join(rootReal, `${args.fileName}.meta.json`);
    const tempManifestPath = path.join(rootReal, `.tmp-${randomUUID()}.meta.json`);
    const kinds = inferColumnKinds(allHeaders, enrichedRows);

    let inst: DuckDbInstanceLike | null = null;
    let conn: DuckDbConnectionLike | null = null;
    try {
      inst = await mod.DuckDBInstance.create(':memory:', {
        autoinstall_known_extensions: 'false',
        autoload_known_extensions: 'false',
      });
      conn = await inst.connect();
      await conn.run(`SET allowed_directories = ['${escapeSqlLiteral(rootReal)}']`);
      await conn.run('SET enable_external_access = false');
      await conn.run('SET lock_configuration = true');

      const colDefs = allHeaders.map((h, i) => `"${h}" ${kinds[i]}`).join(', ');
      await conn.run(`CREATE TABLE "_visra_export" (${colDefs})`);

      if (enrichedRows.length > 0) {
        const placeholders = allHeaders.map((_, i) => `$${i + 1}`).join(', ');
        const ps = await conn.prepare(`INSERT INTO "_visra_export" VALUES (${placeholders})`);
        for (const row of enrichedRows) {
          for (let i = 0; i < allHeaders.length; i += 1) {
            const col = allHeaders[i]!;
            const kind = kinds[i]!;
            const val = row[col];
            const idx = i + 1;
            if (val === null || val === undefined) {
              ps.bindNull(idx);
            } else if (kind === 'BOOLEAN' && typeof val === 'boolean') {
              ps.bindBoolean(idx, val);
            } else if (kind === 'DOUBLE' && typeof val === 'number' && Number.isFinite(val)) {
              ps.bindDouble(idx, val);
            } else {
              ps.bindVarchar(idx, typeof val === 'object' ? JSON.stringify(val) : String(val));
            }
          }
          await ps.run();
        }
      }

      await conn.run(
        `COPY "_visra_export" TO '${escapeSqlLiteral(tempPath)}' (FORMAT PARQUET)`,
      );
      await fs.rename(tempPath, targetPath);

      const manifest: ParquetManifest = {
        fileName: args.fileName,
        markingColumns: markDefs,
        visibleColumns: [...args.headers],
        rowCount: enrichedRows.length,
        createdAtIso: new Date().toISOString(),
      };
      await fs.writeFile(tempManifestPath, JSON.stringify(manifest, null, 2), 'utf8');
      await fs.rename(tempManifestPath, manifestPath);

      const stat = await fs.stat(targetPath);
      return ok({
        fileName: args.fileName,
        rowCount: enrichedRows.length,
        sizeBytes: stat.size,
        columns: [...args.headers],
        rowMarked: markDefs.length > 0,
      });
    } catch (e) {
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      await fs.rm(tempManifestPath, { force: true }).catch(() => undefined);
      return err('INVALID_PARAMS', e instanceof Error ? e.message : String(e));
    } finally {
      conn?.closeSync();
      inst?.closeSync();
    }
  }

  public async runQuery(args: {
    readonly sql: string;
    readonly limit?: number;
    readonly principal?: LakehousePrincipal;
  }): Promise<Result<LakehouseQueryResult>> {
    const mod = await this.loadModule();
    if (!mod) {
      return err('MISSING_POLICY', 'DuckDB native module (@duckdb/node-api) is not installed');
    }
    const requestedLimit = args.limit ?? DEFAULT_LAKEHOUSE_LIMIT;
    if (
      !Number.isInteger(requestedLimit) ||
      requestedLimit < 1 ||
      requestedLimit > this.maxRows
    ) {
      return err('QUERY_LIMIT_EXCEEDED', `limit must be an integer between 1 and ${this.maxRows}`);
    }

    const rootReal = await this.ensureRootReal();
    const safeSqlRes = await validateSafeLakehouseSql(args.sql, rootReal, args.principal);
    if (!safeSqlRes.ok) return safeSqlRes;

    let inst: DuckDbInstanceLike | null = null;
    let conn: DuckDbConnectionLike | null = null;
    try {
      inst = await mod.DuckDBInstance.create(':memory:', {
        autoinstall_known_extensions: 'false',
        autoload_known_extensions: 'false',
      });
      conn = await inst.connect();
      await conn.run(`SET allowed_directories = ['${escapeSqlLiteral(rootReal)}']`);
      await conn.run('SET enable_external_access = false');
      await conn.run('SET lock_configuration = true');

      const verRes = await conn.runAndReadAll('SELECT version() AS ver');
      const verRow = verRes.getRowObjects()[0];
      const engineVersion = typeof verRow?.['ver'] === 'string' ? verRow['ver'] : 'unknown';
      this.cachedVersion = engineVersion;

      const wrappedSql = `SELECT * FROM (${safeSqlRes.value.sql}) AS _visra_lakehouse_q LIMIT ${requestedLimit + 1}`;
      const reader = await conn.runAndReadAll(wrappedSql);
      const rawRows = reader.getRowObjects();
      const truncated = rawRows.length > requestedLimit;
      const sliced = truncated ? rawRows.slice(0, requestedLimit) : rawRows;
      const normalized = sliced.map(normalizeRow);
      return ok({
        rows: normalized,
        rowCount: normalized.length,
        truncated,
        appliedLimit: requestedLimit,
        engineVersion,
        rowLevelFiltered: safeSqlRes.value.rowLevelFiltered,
      });
    } catch (e) {
      return err('SQL_PITFALL_REJECTED', e instanceof Error ? e.message : String(e));
    } finally {
      conn?.closeSync();
      inst?.closeSync();
    }
  }
}
