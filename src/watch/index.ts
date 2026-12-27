/**
 * Visra Live Ops CLI Watcher (src/watch/index.ts).
 *
 * Polls a running Visra server over authenticated HTTP using Node's built-in fetch:
 *   - /readyz (liveness/readiness + latency)
 *   - /api/v1/cluster/status (nodes, leader leases, fenced entities, job counts; admin/visra_operator)
 *   - /api/v1/approvals (pending four-eyes / taint approvals)
 *   - /api/v1/reconcile-queue (UNKNOWN_OUTCOME / DRIFT_CONFLICT / RECONCILING queue)
 *   - /api/v1/jobs (background queue)
 *
 * Zero new dependencies, zero shell execution, zero token printing.
 */

import { err, ok, type Result } from '../contract/index.js';

export interface WatchConfig {
  readonly baseUrl: string;
  readonly token: string;
  readonly tokenEnvName: string;
  readonly intervalSeconds: number;
  readonly once: boolean;
  readonly json: boolean;
  readonly failOnFrozen: boolean;
  readonly color: boolean;
  readonly timeoutMs: number;
}

export interface WatchApprovalItem {
  readonly approvalId: string;
  readonly actionName: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly requestedBy: string;
  readonly createdAtIso: string;
}

export interface WatchFrozenItem {
  readonly actionId: string;
  readonly actionType: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly state: string;
  readonly actorId: string;
  readonly lastErrorCode: string | null;
  readonly updatedAtIso: string;
}

export interface WatchJobItem {
  readonly jobId: string;
  readonly kind: string;
  readonly status: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly lastError: string | null;
}

export interface WatchClusterSummary {
  readonly activeNodes: number;
  readonly staleNodes: number;
  readonly fencedEntities: number;
  readonly readReplicaCount: number;
  readonly leases: readonly {
    readonly leaseName: string;
    readonly holderId: string;
    readonly fencingToken: number;
    readonly expiresAtIso: string;
  }[];
  readonly jobCounts: Readonly<Record<string, number>>;
}

export interface WatchSnapshot {
  readonly capturedAtIso: string;
  readonly baseUrl: string;
  readonly health: {
    readonly status: 'ok' | 'degraded' | 'unreachable';
    readonly version: string | null;
    readonly latencyMs: number;
    readonly error: string | null;
  };
  readonly authError: string | null;
  readonly clusterAccess: 'ok' | 'forbidden' | 'unavailable';
  readonly cluster: WatchClusterSummary | null;
  readonly approvals: readonly WatchApprovalItem[];
  readonly frozen: readonly WatchFrozenItem[];
  readonly jobs: readonly WatchJobItem[];
  readonly warnings: readonly string[];
}

export type WatchEventKind =
  | 'HEALTH_CHANGED'
  | 'NEW_FROZEN'
  | 'RESOLVED_FROZEN'
  | 'NEW_APPROVAL'
  | 'RESOLVED_APPROVAL'
  | 'JOB_DEAD_LETTER'
  | 'NODE_COUNT_CHANGED';

export interface WatchEvent {
  readonly atIso: string;
  readonly kind: WatchEventKind;
  readonly message: string;
}

const DEFAULT_WATCH_URL = 'http://127.0.0.1:8080';
const DEFAULT_INTERVAL_SECONDS = 3;
const DEFAULT_TIMEOUT_MS = 5000;

export function parseWatchArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  isTty: boolean,
): Result<WatchConfig> {
  const urlFlag = argv.find((a) => a.startsWith('--url='))?.slice('--url='.length);
  const rawUrl = (urlFlag || env['VISRA_URL'] || DEFAULT_WATCH_URL).trim();

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return err('INVALID_PARAMS', `Invalid --url value "${rawUrl}"`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return err('INVALID_PARAMS', `--url must use http:// or https:// (got "${parsedUrl.protocol}")`);
  }
  const baseUrl = parsedUrl.toString().replace(/\/+$/, '');

  const intervalFlag = argv.find((a) => a.startsWith('--interval='))?.slice('--interval='.length);
  const intervalSeconds = intervalFlag ? Number(intervalFlag) : DEFAULT_INTERVAL_SECONDS;
  if (!Number.isFinite(intervalSeconds) || intervalSeconds < 1 || intervalSeconds > 300) {
    return err('INVALID_PARAMS', '--interval must be a number between 1 and 300 seconds');
  }

  const timeoutFlag = argv.find((a) => a.startsWith('--timeout-ms='))?.slice('--timeout-ms='.length);
  const timeoutMs = timeoutFlag ? Number(timeoutFlag) : DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 200 || timeoutMs > 30_000) {
    return err('INVALID_PARAMS', '--timeout-ms must be an integer between 200 and 30000');
  }

  const explicitTokenEnv = argv.find((a) => a.startsWith('--token-env='))?.slice('--token-env='.length)?.trim();
  const tokenEnvName = explicitTokenEnv || (env['VISRA_WATCH_TOKEN'] ? 'VISRA_WATCH_TOKEN' : 'VISRA_TOKEN');
  const token = (env[tokenEnvName] ?? '').trim();
  if (!token) {
    return err(
      'UNAUTHORIZED',
      explicitTokenEnv
        ? `Missing Bearer token in env var ${explicitTokenEnv}`
        : 'Missing Bearer token. Set VISRA_WATCH_TOKEN (or VISRA_TOKEN), or pass --token-env=<VAR>.',
    );
  }

  const json = argv.includes('--json');
  const once = argv.includes('--once');
  const failOnFrozen = argv.includes('--fail-on-frozen');
  const noColor = argv.includes('--no-color') || Boolean(env['NO_COLOR']) || json || !isTty;

  return ok({
    baseUrl,
    token,
    tokenEnvName,
    intervalSeconds,
    once,
    json,
    failOnFrozen,
    color: !noColor,
    timeoutMs,
  });
}

function sanitizeError(e: unknown, token: string): string {
  const raw = e instanceof Error ? e.message : String(e);
  return token ? raw.replaceAll(token, '[REDACTED]') : raw;
}

interface HttpJsonFetchResult {
  readonly status: number;
  readonly json: Record<string, unknown> | null;
  readonly error: string | null;
}

async function fetchJson(
  url: string,
  token: string | undefined,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<HttpJsonFetchResult> {
  try {
    const headers: Record<string, string> = {};
    if (token) headers['authorization'] = `Bearer ${token}`;
    const res = await fetchImpl(url, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    let json: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = await res.json();
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      json = null;
    }
    return { status: res.status, json, error: null };
  } catch (e) {
    return { status: 0, json: null, error: sanitizeError(e, token ?? '') };
  }
}

function asArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
}

export async function fetchWatchSnapshot(args: {
  readonly baseUrl: string;
  readonly token: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly nowIso?: () => string;
}): Promise<WatchSnapshot> {
  const fetchImpl = args.fetchImpl ?? fetch;
  const timeoutMs = args.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const capturedAtIso = args.nowIso ? args.nowIso() : new Date().toISOString();
  const warnings: string[] = [];

  const healthStart = Date.now();
  const healthRes = await fetchJson(`${args.baseUrl}/readyz`, undefined, timeoutMs, fetchImpl);
  const latencyMs = Date.now() - healthStart;

  const healthStatus: WatchSnapshot['health']['status'] =
    healthRes.status === 200
      ? 'ok'
      : healthRes.status === 0
        ? 'unreachable'
        : 'degraded';
  const healthVersion =
    typeof healthRes.json?.['version'] === 'string' ? healthRes.json['version'] : null;

  const health: WatchSnapshot['health'] = {
    status: healthStatus,
    version: healthVersion,
    latencyMs,
    error: healthRes.error ?? (healthStatus === 'degraded' ? `HTTP ${healthRes.status}` : null),
  };

  if (healthStatus === 'unreachable') {
    return {
      capturedAtIso,
      baseUrl: args.baseUrl,
      health,
      authError: null,
      clusterAccess: 'unavailable',
      cluster: null,
      approvals: [],
      frozen: [],
      jobs: [],
      warnings: [`Server unreachable: ${health.error ?? 'connection failed'}`],
    };
  }

  const [approvalsRes, frozenRes, jobsRes, clusterRes] = await Promise.all([
    fetchJson(`${args.baseUrl}/api/v1/approvals?limit=50`, args.token, timeoutMs, fetchImpl),
    fetchJson(`${args.baseUrl}/api/v1/reconcile-queue?limit=50`, args.token, timeoutMs, fetchImpl),
    fetchJson(`${args.baseUrl}/api/v1/jobs?limit=50`, args.token, timeoutMs, fetchImpl),
    fetchJson(`${args.baseUrl}/api/v1/cluster/status`, args.token, timeoutMs, fetchImpl),
  ]);

  let authError: string | null = null;
  if ([approvalsRes.status, frozenRes.status, jobsRes.status, clusterRes.status].includes(401)) {
    authError = 'HTTP 401: Bearer token rejected, expired, or revoked';
  }

  const approvals: WatchApprovalItem[] =
    approvalsRes.status === 200
      ? asArray(approvalsRes.json?.['value']).map((r) => ({
          approvalId: String(r['approvalId'] ?? ''),
          actionName: String(r['actionName'] ?? ''),
          entityType: String(r['entityType'] ?? ''),
          entityId: String(r['entityId'] ?? ''),
          requestedBy: String(r['requestedBy'] ?? ''),
          createdAtIso: String(r['createdAtIso'] ?? ''),
        }))
      : [];
  if (approvalsRes.status !== 200 && approvalsRes.status !== 401 && approvalsRes.status !== 404) {
    warnings.push(`approvals: ${approvalsRes.error ?? `HTTP ${approvalsRes.status}`}`);
  }

  const frozen: WatchFrozenItem[] =
    frozenRes.status === 200
      ? asArray(frozenRes.json?.['value']).map((r) => ({
          actionId: String(r['actionId'] ?? ''),
          actionType: String(r['actionType'] ?? ''),
          entityType: String(r['entityType'] ?? ''),
          entityId: String(r['entityId'] ?? ''),
          state: String(r['state'] ?? ''),
          actorId: String(r['actorId'] ?? ''),
          lastErrorCode: typeof r['lastErrorCode'] === 'string' ? r['lastErrorCode'] : null,
          updatedAtIso: String(r['updatedAtIso'] ?? ''),
        }))
      : [];
  if (frozenRes.status !== 200 && frozenRes.status !== 401) {
    warnings.push(`reconcile-queue: ${frozenRes.error ?? `HTTP ${frozenRes.status}`}`);
  }

  const jobs: WatchJobItem[] =
    jobsRes.status === 200
      ? asArray(jobsRes.json?.['value']).map((r) => ({
          jobId: String(r['jobId'] ?? ''),
          kind: String(r['kind'] ?? ''),
          status: String(r['status'] ?? ''),
          attempts: Number(r['attempts'] ?? 0),
          maxAttempts: Number(r['maxAttempts'] ?? 0),
          lastError: typeof r['lastError'] === 'string' ? r['lastError'] : null,
        }))
      : [];
  if (jobsRes.status !== 200 && jobsRes.status !== 401 && jobsRes.status !== 404) {
    warnings.push(`jobs: ${jobsRes.error ?? `HTTP ${jobsRes.status}`}`);
  }

  let clusterAccess: WatchSnapshot['clusterAccess'] = 'unavailable';
  let cluster: WatchClusterSummary | null = null;
  if (clusterRes.status === 200 && clusterRes.json?.['value'] && typeof clusterRes.json['value'] === 'object') {
    const val = clusterRes.json['value'] as Record<string, unknown>;
    const rawCounts =
      val['jobCounts'] && typeof val['jobCounts'] === 'object'
        ? (val['jobCounts'] as Record<string, unknown>)
        : {};
    const jobCounts: Record<string, number> = {};
    for (const [k, v] of Object.entries(rawCounts)) {
      jobCounts[k] = Number(v ?? 0);
    }
    cluster = {
      activeNodes: Number(val['activeNodes'] ?? 0),
      staleNodes: Number(val['staleNodes'] ?? 0),
      fencedEntities: Number(val['fencedEntities'] ?? 0),
      readReplicaCount: Number(val['readReplicaCount'] ?? 0),
      leases: asArray(val['leases']).map((l) => ({
        leaseName: String(l['leaseName'] ?? ''),
        holderId: String(l['holderId'] ?? ''),
        fencingToken: Number(l['fencingToken'] ?? 0),
        expiresAtIso: String(l['expiresAtIso'] ?? ''),
      })),
      jobCounts,
    };
    clusterAccess = 'ok';
  } else if (clusterRes.status === 403) {
    clusterAccess = 'forbidden';
  } else if (clusterRes.status !== 401 && clusterRes.status !== 404) {
    warnings.push(`cluster: ${clusterRes.error ?? `HTTP ${clusterRes.status}`}`);
  }

  return {
    capturedAtIso,
    baseUrl: args.baseUrl,
    health,
    authError,
    clusterAccess,
    cluster,
    approvals,
    frozen,
    jobs,
    warnings,
  };
}

export function diffWatchSnapshots(
  prev: WatchSnapshot | null,
  curr: WatchSnapshot,
): readonly WatchEvent[] {
  if (!prev) return [];
  const events: WatchEvent[] = [];
  const atIso = curr.capturedAtIso;

  if (prev.health.status !== curr.health.status) {
    events.push({
      atIso,
      kind: 'HEALTH_CHANGED',
      message: `Health changed: ${prev.health.status} -> ${curr.health.status}`,
    });
  }

  const prevFrozen = new Map(prev.frozen.map((f) => [f.actionId, f]));
  const currFrozen = new Map(curr.frozen.map((f) => [f.actionId, f]));
  for (const [id, item] of currFrozen) {
    if (!prevFrozen.has(id)) {
      events.push({
        atIso,
        kind: 'NEW_FROZEN',
        message: `Frozen ${item.state}: ${item.actionType} on ${item.entityType}:${item.entityId} (${id})`,
      });
    }
  }
  for (const [id, item] of prevFrozen) {
    if (!currFrozen.has(id)) {
      events.push({
        atIso,
        kind: 'RESOLVED_FROZEN',
        message: `Cleared from reconcile queue: ${item.actionType} on ${item.entityType}:${item.entityId} (${id})`,
      });
    }
  }

  const prevApprovals = new Map(prev.approvals.map((a) => [a.approvalId, a]));
  const currApprovals = new Map(curr.approvals.map((a) => [a.approvalId, a]));
  for (const [id, item] of currApprovals) {
    if (!prevApprovals.has(id)) {
      events.push({
        atIso,
        kind: 'NEW_APPROVAL',
        message: `Pending approval: ${item.actionName} on ${item.entityType}:${item.entityId} by ${item.requestedBy}`,
      });
    }
  }
  for (const [id, item] of prevApprovals) {
    if (!currApprovals.has(id)) {
      events.push({
        atIso,
        kind: 'RESOLVED_APPROVAL',
        message: `Approval closed: ${item.actionName} on ${item.entityType}:${item.entityId} (${id})`,
      });
    }
  }

  if (prev.cluster && curr.cluster) {
    const prevDlq = prev.cluster.jobCounts['DEAD_LETTER'] ?? 0;
    const currDlq = curr.cluster.jobCounts['DEAD_LETTER'] ?? 0;
    if (currDlq > prevDlq) {
      events.push({
        atIso,
        kind: 'JOB_DEAD_LETTER',
        message: `Dead-letter jobs increased: ${prevDlq} -> ${currDlq}`,
      });
    }
    if (
      prev.cluster.activeNodes !== curr.cluster.activeNodes ||
      prev.cluster.staleNodes !== curr.cluster.staleNodes
    ) {
      events.push({
        atIso,
        kind: 'NODE_COUNT_CHANGED',
        message: `Cluster nodes: active ${prev.cluster.activeNodes}->${curr.cluster.activeNodes}, stale ${prev.cluster.staleNodes}->${curr.cluster.staleNodes}`,
      });
    }
  }

  return events;
}

function formatAge(iso: string, nowMs: number): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '?';
  const secs = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h`;
  return `${Math.floor(secs / 86400)}d`;
}

function style(text: string, code: string, enabled: boolean): string {
  return enabled ? `\x1b[${code}m${text}\x1b[0m` : text;
}

export function formatWatchTerminal(
  snapshot: WatchSnapshot,
  recentEvents: readonly WatchEvent[],
  opts: { readonly color: boolean; readonly intervalSeconds: number },
): string {
  const c = opts.color;
  const nowMs = Date.parse(snapshot.capturedAtIso) || Date.now();
  const lines: string[] = [];

  const healthLabel =
    snapshot.health.status === 'ok'
      ? style('OK', '32;1', c)
      : snapshot.health.status === 'degraded'
        ? style('DEGRADED', '33;1', c)
        : style('UNREACHABLE', '31;1', c);

  lines.push(
    `${style('VISRA WATCH', '36;1', c)}  ${snapshot.baseUrl}  ` +
      `status=${healthLabel}  version=${snapshot.health.version ?? '-'}  ` +
      `latency=${snapshot.health.latencyMs}ms  poll=${opts.intervalSeconds}s`,
  );
  lines.push(`Captured: ${snapshot.capturedAtIso}`);

  if (snapshot.authError) {
    lines.push(style(`AUTH ERROR: ${snapshot.authError}`, '31;1', c));
  }
  for (const w of snapshot.warnings) {
    lines.push(style(`WARN: ${w}`, '33', c));
  }

  lines.push('');
  if (snapshot.cluster) {
    const jc = snapshot.cluster.jobCounts;
    const dlq = jc['DEAD_LETTER'] ?? 0;
    const dlqStr = dlq > 0 ? style(`DEAD_LETTER=${dlq}`, '31;1', c) : `DEAD_LETTER=${dlq}`;
    lines.push(style('CLUSTER', '1', c));
    lines.push(
      `  nodes: active=${snapshot.cluster.activeNodes} stale=${snapshot.cluster.staleNodes}  ` +
        `replicas=${snapshot.cluster.readReplicaCount}  fenced_entities=${snapshot.cluster.fencedEntities}`,
    );
    lines.push(
      `  jobs:  QUEUED=${jc['QUEUED'] ?? 0} LEASED=${jc['LEASED'] ?? 0} ` +
        `FAILED=${jc['FAILED'] ?? 0} ${dlqStr} SUCCEEDED=${jc['SUCCEEDED'] ?? 0}`,
    );
    if (snapshot.cluster.leases.length > 0) {
      const leaseStr = snapshot.cluster.leases
        .map((l) => `${l.leaseName}=${l.holderId}(#${l.fencingToken})`)
        .join(', ');
      lines.push(`  leases: ${leaseStr}`);
    }
  } else if (snapshot.clusterAccess === 'forbidden') {
    lines.push(`${style('CLUSTER', '1', c)}  (requires admin or visra_operator role)`);
  } else {
    lines.push(`${style('CLUSTER', '1', c)}  (unavailable)`);
  }

  lines.push('');
  const frozenHead =
    snapshot.frozen.length > 0
      ? style(`FROZEN / RECONCILE QUEUE (${snapshot.frozen.length})`, '31;1', c)
      : style('FROZEN / RECONCILE QUEUE (0)', '1', c);
  lines.push(frozenHead);
  if (snapshot.frozen.length === 0) {
    lines.push('  none');
  } else {
    for (const f of snapshot.frozen.slice(0, 5)) {
      const errTag = f.lastErrorCode ? ` err=${f.lastErrorCode}` : '';
      lines.push(
        `  [${f.state}] ${f.actionType} ${f.entityType}:${f.entityId} ` +
          `actor=${f.actorId} age=${formatAge(f.updatedAtIso, nowMs)}${errTag}`,
      );
    }
  }

  lines.push('');
  const appHead =
    snapshot.approvals.length > 0
      ? style(`PENDING APPROVALS (${snapshot.approvals.length})`, '33;1', c)
      : style('PENDING APPROVALS (0)', '1', c);
  lines.push(appHead);
  if (snapshot.approvals.length === 0) {
    lines.push('  none');
  } else {
    for (const a of snapshot.approvals.slice(0, 5)) {
      lines.push(
        `  ${a.actionName} ${a.entityType}:${a.entityId} ` +
          `by=${a.requestedBy} age=${formatAge(a.createdAtIso, nowMs)} id=${a.approvalId}`,
      );
    }
  }

  const activeJobs = snapshot.jobs.filter((j) => j.status !== 'SUCCEEDED');
  lines.push('');
  lines.push(style(`NON-SUCCEEDED JOBS (${activeJobs.length}/${snapshot.jobs.length} shown)`, '1', c));
  if (activeJobs.length === 0) {
    lines.push('  none');
  } else {
    for (const j of activeJobs.slice(0, 5)) {
      const errTag = j.lastError ? ` err=${j.lastError.slice(0, 60)}` : '';
      lines.push(`  [${j.status}] ${j.kind} ${j.attempts}/${j.maxAttempts} id=${j.jobId}${errTag}`);
    }
  }

  if (recentEvents.length > 0) {
    lines.push('');
    lines.push(style('RECENT EVENTS', '1', c));
    for (const ev of recentEvents.slice(-6)) {
      lines.push(`  ${ev.atIso.slice(11, 19)}Z [${ev.kind}] ${ev.message}`);
    }
  }

  return lines.join('\n');
}

export async function runWatchLoop(
  config: WatchConfig,
  deps?: {
    readonly fetchImpl?: typeof fetch;
    readonly writeOut?: (line: string) => void;
    readonly isTty?: boolean;
  },
): Promise<number> {
  const writeOut = deps?.writeOut ?? ((text: string) => process.stdout.write(text));
  const isTty = deps?.isTty ?? Boolean(process.stdout.isTTY);
  let stopped = false;
  let prev: WatchSnapshot | null = null;
  const recentEvents: WatchEvent[] = [];

  const onSignal = () => {
    stopped = true;
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    do {
      const snapshot = await fetchWatchSnapshot({
        baseUrl: config.baseUrl,
        token: config.token,
        timeoutMs: config.timeoutMs,
        ...(deps?.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      });
      const events = diffWatchSnapshots(prev, snapshot);
      if (events.length > 0) {
        recentEvents.push(...events);
        if (recentEvents.length > 25) {
          recentEvents.splice(0, recentEvents.length - 25);
        }
      }
      prev = snapshot;

      if (config.json) {
        writeOut(JSON.stringify({ type: 'snapshot', snapshot, events }) + '\n');
      } else {
        if (!config.once && isTty) {
          writeOut('\x1b[2J\x1b[H');
        }
        writeOut(
          formatWatchTerminal(snapshot, recentEvents, {
            color: config.color,
            intervalSeconds: config.intervalSeconds,
          }) + '\n',
        );
      }

      if (config.once) {
        if (snapshot.authError) return 1;
        if (config.failOnFrozen && (snapshot.health.status !== 'ok' || snapshot.frozen.length > 0)) {
          return 2;
        }
        return 0;
      }

      const deadline = Date.now() + config.intervalSeconds * 1000;
      while (!stopped && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, Math.min(200, deadline - Date.now())));
      }
    } while (!stopped);
    return 0;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}
