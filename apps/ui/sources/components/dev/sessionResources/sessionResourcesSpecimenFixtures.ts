import {
  MachineProcessesScopedDetailV1Schema,
  SessionProcessSummaryV1Schema,
  type MachineProcessesScopedDetailV1,
  type ScopedProcessCpuReadingV1,
  type ScopedProcessMemoryReadingV1,
  type ScopedProcessRowV1,
} from '@happier-dev/protocol/machines/processes/machineProcessesV1';

import type { SessionAboutResourcesReading } from '@/components/sessions/info/SessionAboutResources';
import type { MachineDaemonRpcFailure } from '@/sync/domains/machines/machineDaemonRpcErrors';
import type { SessionResourcesConnection } from '@/sync/domains/machines/processes/useMachineProcesses';

/**
 * Dev-only: scoped detail answers for the Session Resources specimen (labs r3 and r3b), written as the wire delivers
 * them and parsed by the Protocol schema, so a frame shows what a real answer draws. Names and sizes follow the labs.
 */
export const SPECIMEN_SESSION_ID = 'cmx4specimenq8w2';
const OWNER_ROW = `session:${SPECIMEN_SESSION_ID}`;
const MB = 1024 * 1024;
const at = (hours: number, minutes: number) => { const day = new Date(); day.setHours(hours, minutes, 0, 0); return day.getTime(); };
const OBSERVED = at(10, 42);

type RowInput = Readonly<{ id: number; name: string; parent?: number; role?: ScopedProcessRowV1['role']; displayName?: string;
  command?: string; port?: number; cpu: number | 'warming' | 'missing'; memory: number | 'missing'; started: number }>;

function row(input: RowInput, ownerRowId: string): ScopedProcessRowV1 {
  const cpuPercent: ScopedProcessCpuReadingV1 = typeof input.cpu === 'number' ? { state: 'known', value: input.cpu } : { state: input.cpu };
  const memoryBytes: ScopedProcessMemoryReadingV1 = input.memory === 'missing' ? { state: 'missing' } : { state: 'known', value: Math.round(input.memory * MB) };
  return {
    rowId: `r${input.id}`, ref: `${input.id}:${input.started}`, parentRowId: input.parent === undefined ? ownerRowId : `r${input.parent}`,
    name: input.name, ...(input.displayName ? { displayName: input.displayName } : {}), ...(input.role ? { role: input.role } : {}),
    ...(input.command ? { command: input.command } : {}), pid: input.id, startedAtMs: input.started,
    memoryKind: input.memory === 'missing' ? null : 'rss', level: 'proven', cpuPercent, memoryBytes,
    ...(input.port ? { ports: [{ port: input.port, inventoryEntryId: `port-${input.port}` }] } : {}),
  };
}

function total(rows: readonly RowInput[]) {
  const memory = rows.filter(item => item.memory !== 'missing');
  const cpu = rows.filter(item => typeof item.cpu === 'number');
  const warming = rows.filter(item => item.cpu === 'warming').length;
  return { state: 'measured' as const, processCount: rows.length,
    memoryBytes: memory.length ? { state: 'known' as const, value: memory.reduce((sum, item) => sum + Math.round((item.memory as number) * MB), 0),
      missingCount: rows.length - memory.length } : { state: 'unknown' as const, reason: 'missing_coverage' as const },
    cpuPercent: cpu.length ? { state: 'known' as const, value: Math.round(cpu.reduce((sum, item) => sum + (item.cpu as number), 0) * 10) / 10,
      warmingCount: warming, missingCount: rows.length - cpu.length - warming }
      : { state: 'unknown' as const, reason: warming ? 'warming' as const : 'missing_coverage' as const } };
}

const T = at(10, 31);
const LIVE: readonly RowInput[] = [
  { id: 48190, name: 'claude', role: 'agent', displayName: 'Claude Code', cpu: 1.4, memory: 612, started: T },
  { id: 48213, parent: 48190, name: 'vitest', role: 'test_runner', command: 'vitest run payments --reporter=dot', cpu: 11.6, memory: 1413, started: at(10, 38) },
  { id: 48201, parent: 48190, name: 'typescript-language-server', role: 'language_server', cpu: 0.2, memory: 488, started: T },
  { id: 48202, parent: 48190, name: 'tsc', role: 'type_checker', command: 'tsc --noEmit --watch', cpu: 0.1, memory: 356, started: T },
  { id: 48220, parent: 48190, name: 'vite', role: 'dev_server', displayName: 'Vite', port: 5173, cpu: 0.3, memory: 214, started: at(10, 36) },
  { id: 48195, parent: 48190, name: 'playwright-mcp', role: 'mcp_server', displayName: 'Playwright', cpu: 0, memory: 71, started: T },
  { id: 48196, parent: 48190, name: 'github-mcp-server', role: 'mcp_server', displayName: 'GitHub', cpu: 0, memory: 58, started: T },
  { id: 48197, parent: 48190, name: 'linear-mcp', role: 'mcp_server', displayName: 'Linear', cpu: 0, memory: 33, started: T },
];
const TERMINAL: readonly RowInput[] = [
  { id: 48300, name: 'zsh', role: 'tool_shell', cpu: 0, memory: 0, started: at(10, 35) },
  { id: 48310, parent: 48300, name: 'node', role: 'dev_server', displayName: 'pnpm dev:api', port: 8787, cpu: 0.1, memory: 84, started: at(10, 36) },
  { id: 48311, parent: 48300, name: 'tsx', command: 'tsx watch src/server.ts', cpu: 0.7, memory: 212, started: at(10, 36) },
];
const PARTIAL: readonly RowInput[] = [
  { id: 48190, name: 'claude', role: 'agent', displayName: 'Claude Code', cpu: 0, memory: 190, started: T },
  { id: 48201, parent: 48190, name: 'typescript-language-server', role: 'language_server', cpu: 0, memory: 130, started: T },
  { id: 48220, parent: 48190, name: 'vite', role: 'dev_server', displayName: 'Vite', port: 5173, cpu: 'warming', memory: 64, started: at(10, 41) },
  { id: 48195, parent: 48190, name: 'playwright-mcp', role: 'mcp_server', displayName: 'Playwright', cpu: 0, memory: 36, started: T },
  { id: 48230, parent: 48190, name: 'esbuild', cpu: 'missing', memory: 'missing', started: at(10, 40) },
  { id: 48231, parent: 48190, name: 'node', command: 'node scripts/seed.js', cpu: 'missing', memory: 'missing', started: at(10, 40) },
];
const OFFLINE: readonly RowInput[] = [
  { id: 7101, name: 'cursor-agent', role: 'agent', displayName: 'Cursor Agent', cpu: 0, memory: 540, started: at(10, 2) },
  { id: 7140, parent: 7101, name: 'node', command: 'node scripts/build-index.js', cpu: 0, memory: 1208, started: at(10, 21) },
  { id: 7150, parent: 7101, name: 'meilisearch', role: 'database', port: 7700, cpu: 0, memory: 182, started: at(10, 3) },
];

function live(rows: readonly RowInput[], linked: readonly RowInput[] = [], selected?: number): MachineProcessesScopedDetailV1 {
  const owner = { rowId: OWNER_ROW, owner: { kind: 'session' as const, sessionId: SPECIMEN_SESSION_ID }, state: 'running' as const,
    canStartAgain: true, root: { ref: `${rows[0]!.id}:${rows[0]!.started}`, level: 'proven' as const }, members: rows.map(item => row(item, OWNER_ROW)) };
  const terminalRow = `terminal:t1`;
  const pick = selected === undefined ? undefined : rows.find(item => item.id === selected);
  return MachineProcessesScopedDetailV1Schema.parse({
    kind: 'detail', sessionId: SPECIMEN_SESSION_ID, platform: 'linux', evidenceModel: 'fenced', state: 'live', observedAtMs: OBSERVED,
    total: total(rows), sessionOwner: owner,
    associatedOwners: linked.length ? [{ rowId: terminalRow, owner: { kind: 'terminal', terminalId: 't1', sessionId: SPECIMEN_SESSION_ID },
      state: 'running', root: { ref: `${linked[0]!.id}:${linked[0]!.started}`, level: 'proven' },
      members: linked.map(item => row(item, terminalRow)), total: total(linked) }] : [],
    ...(pick ? { process: { row: { ...row(pick, OWNER_ROW), cwd: '/home/mira/src/payments',
      chain: [{ pid: 48190, name: 'claude' }, { pid: 48205, name: 'pnpm' }, { pid: pick.id, name: pick.name }],
      evidence: [{ kind: 'fence', state: 'met', reason: 'linux_scope' }, { kind: 'parent_chain', state: 'met', reason: 'live_root_chain' },
        { kind: 'marker', state: 'not_met', reason: 'marker_cleared' }], principalName: 'mira' },
      history: Array.from({ length: 120 }, (_, index) => ({ capturedAtMs: OBSERVED - (119 - index) * 30_000,
        memoryBytes: Math.round((600 + 813 * Math.min(1, index / 80)) * MB), cpuPercent: index < 60 ? 0.4 : 9 + (index % 7) * 0.6 })) } } : {}),
  });
}

export type SessionResourcesSpecimenScene = Readonly<{
  detail: MachineProcessesScopedDetailV1 | null; connection: SessionResourcesConnection; machineName: string;
  failure?: MachineDaemonRpcFailure; processRef?: string;
  /** A hostless Session (lab r3 `tab-cloud`): nothing is read; the phone page draws the not-applicable notice. */
  hostless?: boolean;
}>;

/**
 * What the daemon answers once a process is drilled into: the same answer, with that process's own row (and no
 * history yet). A ref not in the answer stays without one, as the daemon leaves it, so "gone" still draws.
 */
export function withSpecimenProcess(detail: MachineProcessesScopedDetailV1 | null, ref: string | null): MachineProcessesScopedDetailV1 | null {
  if (!detail || detail.state !== 'live' || !ref || detail.process?.row.ref === ref) return detail;
  const owners = [...(detail.sessionOwner ? [detail.sessionOwner] : []), ...detail.associatedOwners];
  const member = owners.flatMap(owner => owner.members).find(candidate => candidate.ref === ref);
  const { process: _previous, ...answer } = detail;
  return member ? { ...answer, process: { row: member } } : answer;
}

const warming = LIVE.map(item => ({ ...item, cpu: 'warming' as const }));
export const SESSION_RESOURCES_SPECIMEN_SCENES: Readonly<Record<string, SessionResourcesSpecimenScene>> = {
  'tab-partial': { detail: live(PARTIAL), connection: 'live', machineName: 'build-box' },
  'tab-live': { detail: live(LIVE, TERMINAL), connection: 'live', machineName: 'build-box' },
  'tab-killtree': { detail: live(LIVE, TERMINAL), connection: 'live', machineName: 'build-box' },
  'tab-warming': { detail: live(warming, []), connection: 'live', machineName: 'build-box' },
  'tab-reconnecting': { detail: live(PARTIAL), connection: 'reconnecting', machineName: 'build-box' },
  'tab-offline': { detail: live(OFFLINE), connection: 'offline', machineName: 'Studio' },
  'tab-detail': { detail: live(LIVE, TERMINAL, 48213), connection: 'live', machineName: 'build-box', processRef: `48213:${at(10, 38)}` },
  'tab-loading': { detail: null, connection: 'live', machineName: 'build-box' },
  'tab-empty': { detail: MachineProcessesScopedDetailV1Schema.parse({ kind: 'detail', sessionId: SPECIMEN_SESSION_ID, platform: 'darwin',
    evidenceModel: 'tree_and_marker', state: 'empty' }), connection: 'live', machineName: 'MacBook Pro' },
  // Runs in the shared process, which holds nothing of this Session alone.
  'tab-shared-process': { detail: MachineProcessesScopedDetailV1Schema.parse({ kind: 'detail', sessionId: SPECIMEN_SESSION_ID, platform: 'linux',
    evidenceModel: 'fenced', state: 'live', observedAtMs: OBSERVED, total: { state: 'empty' }, associatedOwners: [],
    sessionOwner: { rowId: OWNER_ROW, owner: { kind: 'session', sessionId: SPECIMEN_SESSION_ID }, state: 'running', canStartAgain: false,
      hostedSession: true, root: { ref: '4100:1', level: 'proven' }, members: [] } }), connection: 'live', machineName: 'build-box' },
  'tab-older': { detail: null, connection: 'live', machineName: 'build-box',
    failure: { ok: false, reason: 'older_happier' } },
  'tab-monitoring-off': { detail: MachineProcessesScopedDetailV1Schema.parse({ kind: 'detail', sessionId: SPECIMEN_SESSION_ID, platform: 'linux',
    evidenceModel: 'fenced', state: 'unavailable', reason: 'monitoring_off', canChangeMonitoring: true }), connection: 'live', machineName: 'build-box' },
  'tab-cloud': { detail: null, connection: 'live', machineName: 'Codex Cloud', hostless: true },
  'tab-monitoring-off-member': { detail: MachineProcessesScopedDetailV1Schema.parse({ kind: 'detail', sessionId: SPECIMEN_SESSION_ID,
    platform: 'linux', evidenceModel: 'fenced', state: 'unavailable', reason: 'monitoring_off', canChangeMonitoring: false }),
    connection: 'live', machineName: 'build-box' },
};

const summary = (value: unknown) => SessionProcessSummaryV1Schema.parse(value);
const LIVE_SUMMARY = summary({ state: 'live', observedAtMs: OBSERVED, total: { state: 'measured', processCount: 6,
  cpuPercent: { state: 'known', value: 13.6, warmingCount: 0, missingCount: 0 }, memoryBytes: { state: 'known', value: Math.round(3287 * MB), missingCount: 0 } } });
const quietAbout = { held: false, offline: false, failure: undefined, refused: false } as const;

/** Every value About's Resources row can say (lab r3b `info-states`), each from the reading the summary hook returns. */
export const SESSION_ABOUT_SPECIMEN_STATES: readonly Readonly<{ key: string; machineName: string; resources?: SessionAboutResourcesReading }>[] = [
  { key: 'live', machineName: 'build-box', resources: { ...quietAbout, reading: LIVE_SUMMARY } },
  { key: 'measuring', machineName: 'build-box', resources: { ...quietAbout, reading: summary({ state: 'live', observedAtMs: OBSERVED,
    total: { state: 'measured', processCount: 6, cpuPercent: { state: 'unknown', reason: 'warming' },
      memoryBytes: { state: 'known', value: Math.round(3287 * MB), missingCount: 0 } } }) } },
  { key: 'partial', machineName: 'build-box', resources: { ...quietAbout, reading: summary({ state: 'live', observedAtMs: OBSERVED,
    total: { state: 'measured', processCount: 6, cpuPercent: { state: 'known', value: 0, warmingCount: 1, missingCount: 2 },
      memoryBytes: { state: 'known', value: Math.round(420 * MB), missingCount: 2 } } }) } },
  { key: 'reconnecting', machineName: 'build-box', resources: { ...quietAbout, held: true, reading: LIVE_SUMMARY } },
  { key: 'offline', machineName: 'Studio', resources: { ...quietAbout, held: true, offline: true, reading: LIVE_SUMMARY } },
  { key: 'empty', machineName: 'MacBook Pro', resources: { ...quietAbout, reading: summary({ state: 'empty' }) } },
  { key: 'monitoring-off', machineName: 'build-box', resources: { ...quietAbout,
    reading: summary({ state: 'unavailable', reason: 'monitoring_off', canChangeMonitoring: true }) } },
  { key: 'older', machineName: 'build-box', resources: { ...quietAbout, reading: undefined, failure: { ok: false, reason: 'older_happier' } } },
  { key: 'unmeasured', machineName: 'build-box', resources: { ...quietAbout, reading: summary({ state: 'unavailable', reason: 'read_failed' }) } },
  { key: 'refused', machineName: 'build-box', resources: { ...quietAbout, refused: true, reading: undefined } },
  { key: 'not-applicable', machineName: 'Codex Cloud' },
];
