import type {
  AppGroupRowV1,
  LeftBehindRowV1,
  MachineProcessesAnswerV1,
  NotHappierRowV1,
  OwnerRowV1,
  ProcessOwnerRefV1,
  ProcessOwnershipLevelV1,
  ProcessRowV1,
  ScopedProcessCpuReadingV1,
  ScopedProcessMemoryReadingV1,
} from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import type { TranslationKeyNoParams } from '@/text';

import { selectMachineProcessesLeftBehind } from '@/sync/domains/machines/processes/selectMachineProcessesLeftBehind';
import { attributeMachineUsage, type MachineUsageFacts } from '@happier-dev/protocol/machines/resources/machineUsageAttribution';

/**
 * The Processes tab's one presentation model (plan 30 §10, lab `rp`): what rows the tree shows, in which
 * order, folded how, narrowed by a search, and the totals that close it. Pure: the tab, plan 60's read-only
 * tool body and the Overview's "Using the most" (VU-7) all draw from this, so they can never disagree.
 */

export type ProcessesSortKey = 'memory' | 'cpu';
export type ProcessesSort = Readonly<{
  key: ProcessesSortKey;
  direction: 'ascending' | 'descending';
}>;
export type ProcessesGroup =
  | 'happier'
  | 'leftBehind'
  | 'notHappier'
  | 'otherPeople'
  | 'linked';

type Figures = Readonly<{
  cpuPercent: number | null;
  memoryBytes: number | null;
}>;
type Node = Readonly<{
  key: string;
  parentKey: string | null;
  group: ProcessesGroup;
}>;

export type ProcessesOwnerItem = Node &
  Figures &
  Readonly<{
    kind: 'owner';
    owner: OwnerRowV1;
    processCount: number;
    /** The owner's own root process (a session's runner), which Kill tree ends; never the process it shares with others. */
    rootRef: string | null;
    rootLevel: ProcessRowV1['level'];
    ports: NonNullable<ProcessRowV1['ports']>;
    hasChildren: boolean;
    /** While searching: how many of its processes match. */
    matchCount: number | null;
  }>;
export type ProcessesProcessItem = Node &
  Figures &
  Readonly<{
    kind: 'process';
    ownerKey: string;
    owner: OwnerRowV1;
    row: ProcessRowV1;
    hasChildren: boolean;
    /** How many Sessions run in this process and would end with it. */
    hostedSessionCount?: number;
    /** A scoped answer's own reading (Session Resources): measured 0, still measuring and couldn't be measured differ. */
    reading?: ProcessRowReadings;
  }>;
/** A process's CPU and memory as a scoped answer gives them (lab r3b `tab-partial`). */
export type ProcessRowReadings = Readonly<{ cpu: ScopedProcessCpuReadingV1; memory: ScopedProcessMemoryReadingV1 }>;
export type ProcessesFoldItem = Node &
  Figures &
  Readonly<{ kind: 'fold'; count: number; reason: 'idle' | 'mcp' | 'unread' }>;
export type ProcessesLeftBehindItem = Node &
  Figures &
  Readonly<{ kind: 'leftBehind'; row: LeftBehindRowV1 }>;
export type ProcessesHappierItem = Node &
  Figures &
  Readonly<{ kind: 'happier'; ownerCount: number; processCount: number }>;
export type ProcessesAppItem = Node &
  Figures &
  Readonly<{ kind: 'app'; app: AppGroupRowV1; count: number }>;
export type ProcessesAppMemberItem = Node &
  Figures &
  Readonly<{ kind: 'appMember'; row: NotHappierRowV1 }>;
export type ProcessesOtherPeopleItem = Node &
  Figures &
  Readonly<{ kind: 'otherPeople'; count: number; names: readonly string[] }>;

export type ProcessesItem =
  | ProcessesOwnerItem
  | ProcessesProcessItem
  | ProcessesFoldItem
  | ProcessesLeftBehindItem
  | ProcessesHappierItem
  | ProcessesAppItem
  | ProcessesAppMemberItem
  | ProcessesOtherPeopleItem;

export type MachineProcessesViewInput = Readonly<{
  answer: MachineProcessesAnswerV1;
  scope: 'happier' | 'all';
  sort: ProcessesSort;
  query?: string;
  /** The owner's name as the app shows it (session title, service title), so a search finds it by name. */
  ownerTitle?: (owner: OwnerRowV1) => string | null;
  /** Rows that have left the list (a stop in flight); the exit animation owns them. */
  hidden?: ReadonlySet<string>;
  /** Fold rows the person opened. */
  unfolded?: ReadonlySet<string>;
  /** Owners only, biggest first (the Overview's "Using the most", VU-7). */
  ownersOnly?: boolean;
  /**
   * With `ownersOnly`: an owner still opens onto its processes. An owner whose processes the answer does not hold yet
   * keeps one folded line that counts them.
   */
  openable?: boolean;
  /** Session Resources shows the selected Session's root as a process and keeps associated owners separate. */
  sessionId?: string;
  /** With `sessionId`: the scoped answer's readings by process ref, carried onto the process items. */
  readings?: ReadonlyMap<string, ProcessRowReadings>;
  /** Only Left behind (`filter=leftBehind`); its count and figures are unchanged. */
  leftBehindOnly?: boolean;
  /** The Kind select: only owners of this kind, and the Left behind rows such owners left. */
  kind?: ProcessOwnerKind | null;
  limit?: number;
}>;

export type ProcessOwnerKind = ProcessOwnerRefV1['kind'];

/**
 * Every owner kind the Processes wire carries, with its Kind select title. Keyed by the protocol's owner union, so a
 * kind added there must be named here before this compiles; its order is the select's order.
 */
export const PROCESS_OWNER_KIND_TITLE_KEYS = {
  session: 'machineProcesses.kind.session',
  terminal: 'machineProcesses.kind.terminal',
  service: 'machineProcesses.kind.service',
  container: 'machineProcesses.kind.container',
  run: 'machineProcesses.kind.run',
  browser_sidecar: 'machineProcesses.kind.browser_sidecar',
  workspace_sync: 'machineProcesses.kind.workspace_sync',
  happier: 'machineProcesses.kind.happier',
} as const satisfies Readonly<Record<ProcessOwnerKind, TranslationKeyNoParams>>;

const PROCESS_OWNER_KINDS = Object.keys(PROCESS_OWNER_KIND_TITLE_KEYS) as readonly ProcessOwnerKind[];

/** The owner kinds this answer holds (its owners and what they left behind), in the owner union's order. */
export function listMachineProcessesKinds(answer: Pick<MachineProcessesAnswerV1, 'owners' | 'leftBehind'>): readonly ProcessOwnerKind[] {
  const held = new Set<ProcessOwnerKind>([...answer.owners.map((row) => row.owner.kind), ...answer.leftBehind.map((row) => row.owner.kind)]);
  return PROCESS_OWNER_KINDS.filter((kind) => held.has(kind));
}

export type MachineProcessesMatch = Readonly<
  { matched: number; total: number } & Figures
>;

export type MachineProcessesView = Readonly<{
  items: readonly ProcessesItem[];
  /** Branches a search opened so its matches are visible. */
  revealKeys: readonly string[];
  /** The canonical Left behind set for the rows shown: the group's count, size and cleanup refs. */
  leftBehind: ReturnType<typeof selectMachineProcessesLeftBehind>;
  match: MachineProcessesMatch | null;
  /** With `sessionId`: that Session's own owner, not drawn as a row (its processes are) but acted on (Stop, Kill tree). */
  sessionOwner?: ProcessesOwnerItem;
}>;

/** A rounded 0 % (what the table prints as "0%"). */
const IDLE_CPU_PERCENT = 0.05;
/** One idle row is a row; two or more fold (lab `rp` F: "4 more at 0%", "2 MCP servers, idle"). */
const FOLD_MIN_ROWS = 2;

const ownerKeyOf = (owner: OwnerRowV1) => `o:${owner.rowId}`;
const processKeyOf = (row: ProcessRowV1) => `p:${row.rowId}`;

function compareSyntheticKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareFigures(sort: ProcessesSort) {
  const sign = sort.direction === 'descending' ? -1 : 1;
  return (
    left: Figures & { key: string },
    right: Figures & { key: string },
  ) => {
    const a = sort.key === 'cpu' ? left.cpuPercent : left.memoryBytes;
    const b = sort.key === 'cpu' ? right.cpuPercent : right.memoryBytes;
    if (a === null || b === null)
      return a === b ? compareSyntheticKeys(left.key, right.key) : a === null ? 1 : -1;
    return a === b ? compareSyntheticKeys(left.key, right.key) : (a - b) * sign;
  };
}

function sum(values: readonly (number | null | undefined)[]): number | null {
  let total = 0;
  for (const value of values) {
    if (value == null) return null;
    total += value;
  }
  return total;
}

function roleWords(role: ProcessRowV1['role']): string | undefined {
  return role?.replaceAll('_', ' ');
}

function matchesProcess(row: ProcessRowV1, query: string): boolean {
  return [
    row.name,
    row.displayName,
    row.command,
    roleWords(row.role),
    row.browserEngine,
    row.driverLabel,
    String(row.pid),
    ...(row.ports ?? []).map((port) => String(port.port)),
  ].some((value) => value?.toLocaleLowerCase().includes(query));
}

/** The root a person thinks of as the owner itself (a session's runner): the earliest of its top-level processes. */
function selectOwnerTopLevel(owner: OwnerRowV1, ids: ReadonlySet<string>): ProcessRowV1[] {
  return owner.members.filter(
    (row) =>
      row.parentRowId === owner.rowId ||
      row.parentRowId == null ||
      !ids.has(row.parentRowId),
  );
}

function resolveOwnerRootFromTopLevel(top: readonly ProcessRowV1[]): ProcessRowV1 | null {
  let best: ProcessRowV1 | null = null;
  for (const row of top) {
    if (
      best === null
      || row.startedAtMs < best.startedAtMs
      || (row.startedAtMs === best.startedAtMs && compareSyntheticKeys(row.rowId, best.rowId) < 0)
    ) {
      best = row;
    }
  }
  return best;
}

/** A Session that runs only inside the shared process: it has no figures of its own to add, rank or fold. */
const hasNoProcess = (item: ProcessesItem): boolean => item.kind === 'owner' && item.processCount === 0;

/** Fold trailing idle siblings (sorted by CPU) into one line, unless the person opened it. */
function foldIdle<T extends ProcessesItem>(
  siblings: readonly T[],
  input: MachineProcessesViewInput,
  parentKey: string | null,
  group: ProcessesGroup,
  isMcp: (item: T) => boolean,
  keepVisible?: (item: T) => boolean,
): Readonly<{ shown: readonly ProcessesItem[]; folded: ReadonlySet<string> }> {
  if (input.sort.key !== 'cpu' || input.query?.trim())
    return { shown: siblings, folded: new Set() };
  let start = siblings.length;
  while (start > 0) {
    const sibling = siblings[start - 1]!;
    if (!hasNoProcess(sibling) && (sibling.cpuPercent === null || sibling.cpuPercent >= IDLE_CPU_PERCENT)) break;
    start -= 1;
  }
  const idle = siblings.slice(start).filter(item => !hasNoProcess(item) && !keepVisible?.(item));
  const key = `f:${parentKey ?? group}`;
  if (idle.length < FOLD_MIN_ROWS || input.unfolded?.has(key))
    return { shown: siblings, folded: new Set() };
  const fold: ProcessesFoldItem = {
    kind: 'fold',
    key,
    parentKey,
    group,
    count: idle.length,
    reason: idle.every(isMcp) ? 'mcp' : 'idle',
    cpuPercent: sum(idle.map((item) => item.cpuPercent)),
    memoryBytes: sum(idle.map((item) => item.memoryBytes)),
  };
  const folded = new Set(idle.map(item => item.key));
  return { shown: [...siblings.filter(item => !folded.has(item.key)), fold], folded };
}

type OwnerBuild = Readonly<{
  owner: ProcessesOwnerItem;
  descendants: readonly ProcessesItem[];
  matched: number;
  matchFigures: Figures;
  /** Processes the search kept only because something under them matches: every one of these must open. */
  branchKeys: readonly string[];
}>;

function buildOwner(
  owner: OwnerRowV1,
  input: MachineProcessesViewInput,
  query: string,
  hostedSessions: ReadonlyMap<string, number>,
): OwnerBuild | null {
  const ownerKey = ownerKeyOf(owner);
  const memberIds = new Set(owner.members.map((row) => row.rowId));
  // The root folds into its owner row when it is the owner's only top-level process.
  const topLevel = selectOwnerTopLevel(owner, memberIds);
  const root = resolveOwnerRootFromTopLevel(topLevel);
  const absorbedRoot = !input.sessionId && topLevel.length === 1 ? root : null;
  const inlineSession = owner.owner.kind === 'session' && owner.owner.sessionId === input.sessionId;
  const group = input.sessionId && !inlineSession ? 'linked' : 'happier';
  const parentOf = (row: ProcessRowV1): string => {
    // A presented Session's own processes read as one flat list (lab r3 `tab-live`); its linked owners keep their trees.
    if (
      inlineSession ||
      !row.parentRowId ||
      row.parentRowId === owner.rowId ||
      row.parentRowId === absorbedRoot?.rowId
    )
      return ownerKey;
    return memberIds.has(row.parentRowId)
      ? `p:${row.parentRowId}`
      : ownerKey;
  };
  // An owner that opens in place (the Overview) opens onto its only process too (lab b1: every row has its chevron).
  const members = input.openable && owner.members.length === 1 ? owner.members : owner.members.filter(
    (row) => row.rowId !== absorbedRoot?.rowId,
  );
  const children = new Map<string, ProcessRowV1[]>();
  for (const row of members) {
    const parent = parentOf(row);
    let list = children.get(parent);
    if (!list) {
      list = [];
      children.set(parent, list);
    }
    list.push(row);
  }
  const visibleOnCpuSort = new Set<string>();
  if (input.sessionId && input.sort.key === 'cpu') {
    const byKey = new Map(members.map(row => [processKeyOf(row), row]));
    for (const leaf of members) {
      if (leaf !== root && leaf.role !== 'mcp_server') continue;
      let row: ProcessRowV1 | undefined = leaf;
      while (row && !visibleOnCpuSort.has(processKeyOf(row))) {
        visibleOnCpuSort.add(processKeyOf(row));
        row = byKey.get(parentOf(row));
      }
    }
  }
  const ownerTitle = input.ownerTitle?.(owner)?.toLocaleLowerCase() ?? '';
  const ownerMatches =
    query.length > 0 &&
    (ownerTitle.includes(query) ||
      (absorbedRoot !== null && matchesProcess(absorbedRoot, query)));
  // While searching, a process stays when it or something under it matches; the owner opens to show it.
  const keep = new Set<string>();
  const branchKeys: string[] = [];
  let matched = 0;
  let matchedCpu: number | null = 0;
  let matchedMemory: number | null = 0;
  // A browser's figures already include its helpers.
  const countedInBrowser = new Set<string>();
  if (query && !ownerMatches) {
    const visit = (key: string): boolean => {
      let any = false;
      for (const row of children.get(key) ?? []) {
        const self = matchesProcess(row, query);
        if (self) {
          matched += 1;
          if (!countedInBrowser.has(row.ref)) {
            const figures = row.browserGroup?.totals ?? row;
            matchedCpu = matchedCpu === null || figures.cpuPercent == null ? null : matchedCpu + figures.cpuPercent;
            matchedMemory = matchedMemory === null || figures.memoryBytes === null ? null : matchedMemory + figures.memoryBytes;
          }
          for (const ref of row.browserGroup?.memberRefs ?? []) countedInBrowser.add(ref);
        }
        const below = visit(processKeyOf(row));
        if (below) branchKeys.push(processKeyOf(row));
        if (self || below) {
          keep.add(processKeyOf(row));
          any = true;
        }
      }
      return any;
    };
    if (!visit(ownerKey)) return null;
  } else if (ownerMatches) {
    matched = owner.members.length;
    if (matched > 0) {
      matchedCpu = owner.totals.cpuPercent ?? null;
      matchedMemory = owner.totals.memoryBytes;
    }
  }
  // Ending a process that started the shared one ends the Sessions in it too.
  const countHostedSessions = (row: ProcessRowV1): number => (children.get(processKeyOf(row)) ?? [])
    .reduce((count, child) => count + countHostedSessions(child), hostedSessions.get(row.ref) ?? 0);
  const compare = compareFigures(input.sort);
  const descendants: ProcessesItem[] = [];
  const emit = (parentKey: string) => {
    const rows = (children.get(parentKey) ?? [])
      .filter(
        (row) =>
          (!query || ownerMatches || keep.has(processKeyOf(row))) &&
          !input.hidden?.has(processKeyOf(row)),
      )
      .map((row): ProcessesProcessItem => ({
        ...(hostedSessions.size > 0 && countHostedSessions(row) > 0 ? { hostedSessionCount: countHostedSessions(row) } : {}),
        kind: 'process',
        key: processKeyOf(row),
        parentKey,
        group,
        ownerKey,
        owner,
        row,
        cpuPercent: (row.browserGroup?.totals ?? row).cpuPercent ?? null,
        memoryBytes: (row.browserGroup?.totals ?? row).memoryBytes,
        hasChildren: (children.get(processKeyOf(row)) ?? []).length > 0,
        ...(input.readings?.has(row.ref) ? { reading: input.readings.get(row.ref)! } : {}),
      }))
      .sort(compare);
    const { shown } = foldIdle(
      rows,
      input,
      parentKey,
      group,
      (item) => item.row.role === 'mcp_server',
      item => visibleOnCpuSort.has(item.key),
    );
    for (const item of shown) {
      descendants.push(inlineSession && parentKey === ownerKey ? { ...item, parentKey: null } : item);
      if (item.kind === 'process') emit(item.key);
    }
  };
  const opens = !input.ownersOnly || input.openable === true;
  if (opens) emit(ownerKey);
  if (input.openable && owner.members.length === 0 && owner.totals.processCount > 0) {
    descendants.push({ kind: 'fold', key: `f:${ownerKey}`, parentKey: ownerKey, group, count: owner.totals.processCount, reason: 'unread',
      cpuPercent: owner.totals.cpuPercent ?? null, memoryBytes: owner.totals.memoryBytes });
  }
  return {
    owner: {
      kind: 'owner',
      key: ownerKey,
      parentKey: null,
      group,
      owner,
      cpuPercent: owner.totals.cpuPercent ?? null,
      memoryBytes: owner.totals.memoryBytes,
      processCount: owner.totals.processCount,
      rootRef: owner.hostedSession ? null : owner.root?.ref ?? null,
      rootLevel: owner.root?.level ?? 'unknown',
      // A list draws a linked owner as one row, so that row carries the listeners of everything it holds.
      ports: group === 'linked' ? owner.members.flatMap(row => row.ports ?? []) : absorbedRoot?.ports ?? [],
      hasChildren: members.length > 0 && opens,
      matchCount: query ? matched : null,
    },
    descendants,
    matched,
    matchFigures: { cpuPercent: matchedCpu, memoryBytes: matchedMemory },
    branchKeys,
  };
}

export function buildMachineProcessesView(
  input: MachineProcessesViewInput,
): MachineProcessesView {
  const { answer } = input;
  const query = input.query?.trim().toLocaleLowerCase() ?? '';
  const compare = compareFigures(input.sort);
  const items: ProcessesItem[] = [];
  const revealKeys: string[] = [];
  let sessionOwner: ProcessesOwnerItem | undefined;
  let matched = 0;

  const hostedSessions = new Map<string, number>();
  for (const { hostedSession, root } of answer.owners) {
    if (hostedSession && root) hostedSessions.set(root.ref, (hostedSessions.get(root.ref) ?? 0) + 1);
  }
  const kind = input.kind ?? null;
  const owners = answer.owners
    .filter((owner) => kind === null || owner.owner.kind === kind)
    .map((owner) => buildOwner(owner, input, query, hostedSessions))
    .filter(
      (build): build is OwnerBuild =>
        build !== null && !input.hidden?.has(build.owner.key) && !(input.ownersOnly && hasNoProcess(build.owner)),
    )
    .sort((left, right) => compare(left.owner, right.owner));
  for (const build of owners) matched += build.matched;

  if (input.scope === 'all' && !input.ownersOnly) {
    // All processes: Happier's own work is one row; its owners stay one tab away.
    if (owners.length > 0) {
      const measured = owners.filter((build) => !hasNoProcess(build.owner));
      items.push({
        kind: 'happier',
        key: 'happier',
        parentKey: null,
        group: 'happier',
        ownerCount: owners.length,
        processCount: owners.reduce(
          (total, build) => total + build.owner.processCount,
          0,
        ),
        cpuPercent: sum(measured.map((build) => build.owner.cpuPercent)),
        memoryBytes: sum(measured.map((build) => build.owner.memoryBytes)),
      });
    }
  } else {
    const shownOwners =
      input.limit === undefined ? owners : owners.slice(0, input.limit);
    const shownOwnerByKey = new Map(shownOwners.map((build) => [build.owner.key, build] as const));
    const { shown, folded } = foldIdle(
      shownOwners.map((build) => build.owner),
      input,
      null,
      'happier',
      () => false,
      input.sessionId ? () => true : undefined,
    );
    for (const owner of shown) {
      if (owner.kind === 'owner' && owner.owner.owner.kind === 'session' && owner.owner.owner.sessionId === input.sessionId) sessionOwner = owner;
      else items.push(owner);
      if (owner.kind !== 'owner') continue;
      const build = shownOwnerByKey.get(owner.key)!;
      if (folded.has(owner.key)) continue;
      items.push(...build.descendants);
      if (query && build.matched > 0 && build.descendants.length > 0)
        revealKeys.push(owner.key, ...build.branchKeys);
    }
  }

  const leftBehind = selectMachineProcessesLeftBehind(
    kind === null ? answer.leftBehind : answer.leftBehind.filter((row) => row.owner.kind === kind),
    query ? { query } : {},
  );
  if (!input.ownersOnly) {
    const leftItems = leftBehind.items
      .filter((row) => !input.hidden?.has(`l:${row.ref}`))
      .map((row): ProcessesLeftBehindItem => ({
        kind: 'leftBehind',
        key: `l:${row.ref}`,
        parentKey: null,
        group: 'leftBehind',
        row,
        cpuPercent: row.cpuPercent ?? null,
        memoryBytes: row.memoryBytes,
      }));
    // Left behind keeps the daemon's order (oldest confirmed first); the group's count is the selector's.
    items.push(...leftItems);
    matched += leftBehind.count;
  }

  // What the search ran over and what it matched among other apps' processes (All processes only).
  let externalTotal = 0;
  const externalMatches: (Figures & Readonly<{ count: number }>)[] = [];
  if (input.scope === 'all' && !input.ownersOnly) {
    const apps = (answer.notHappier ?? [])
      .map((app): ProcessesAppItem => ({
        kind: 'app',
        key: `a:${app.appGroup}`,
        parentKey: null,
        group: 'notHappier',
        app,
        count: app.members.length,
        cpuPercent: sum(app.members.map((row) => row.cpuPercent)),
        memoryBytes: sum(app.members.map((row) => row.memoryBytes)),
      }))
      .sort(compare);
    for (const app of apps) {
      externalTotal += app.count;
      // An app named by the search shows every member; otherwise only the members that match, under an opened app.
      const appMatches = query.length > 0 && app.app.appGroup.toLocaleLowerCase().includes(query);
      const members = app.app.members
        .filter((row) => !query || appMatches || row.name.toLocaleLowerCase().includes(query))
        .map((row): ProcessesAppMemberItem => ({
          kind: 'appMember',
          key: `m:${row.ref}`,
          parentKey: app.key,
          group: 'notHappier',
          row,
          cpuPercent: row.cpuPercent ?? null,
          memoryBytes: row.memoryBytes,
        }));
      if (query && members.length === 0) continue;
      if (query) {
        externalMatches.push(...members.map((member) => ({ count: 1, cpuPercent: member.cpuPercent, memoryBytes: member.memoryBytes })));
        if (!appMatches) revealKeys.push(app.key);
      }
      items.push(app);
      items.push(...members.filter((member) => !input.hidden?.has(member.key)).sort(compare));
    }
    const others = answer.otherPrincipals;
    if (others && others.count > 0) {
      externalTotal += others.count;
      const othersMatch = query.length > 0 && others.names.some((name) => name.toLocaleLowerCase().includes(query));
      if (!query || othersMatch) {
        if (othersMatch) externalMatches.push({ count: others.count, cpuPercent: others.cpuPercent ?? null, memoryBytes: others.memoryBytes });
        items.push({
          kind: 'otherPeople',
          key: 'others',
          parentKey: null,
          group: 'otherPeople',
          count: others.count,
          names: others.names,
          cpuPercent: others.cpuPercent ?? null,
          memoryBytes: others.memoryBytes,
        });
      }
    }
  }

  const total = answer.totals.happier.processCount + answer.leftBehind.length + externalTotal;
  const match = query
    ? {
        matched: matched + externalMatches.reduce((count, entry) => count + entry.count, 0),
        total,
        cpuPercent: sum([
          ...owners.map((build) => build.matchFigures.cpuPercent),
          ...leftBehind.items.map((row) => row.cpuPercent),
          ...externalMatches.map((entry) => entry.cpuPercent),
        ]),
        memoryBytes: sum([
          ...owners.map((build) => build.matchFigures.memoryBytes),
          ...leftBehind.items.map((row) => row.memoryBytes),
          ...externalMatches.map((entry) => entry.memoryBytes),
        ]),
      }
    : null;
  return {
    items: input.leftBehindOnly ? items.filter((item) => item.kind === 'leftBehind') : items,
    revealKeys,
    leftBehind,
    match,
    ...(sessionOwner ? { sessionOwner } : {}),
  };
}

export type MachineProcessesVitalsFacts = MachineUsageFacts;

export type MachineProcessesTotals = Readonly<{
  happier: Figures & Readonly<{ processCount: number }>;
  leftBehind: Figures & Readonly<{ processCount: number }>;
  /** The machine's use not counted under Happier, from the same vitals the tiles show; `null` when not reported. */
  everythingElse: Figures;
}>;

/** "Happier in total" and "Everything else on <machine>" (the two rows that close the tree, and VU-7's). */
export function selectMachineProcessesTotals(
  answer: MachineProcessesAnswerV1,
  vitals: MachineProcessesVitalsFacts | null,
): MachineProcessesTotals {
  const happier = {
    processCount: answer.totals.happier.processCount,
    cpuPercent: answer.totals.happier.cpuPercent ?? null,
    memoryBytes: answer.totals.happier.memoryBytes,
  };
  const leftBehind = {
    processCount: answer.totals.leftBehind.processCount,
    cpuPercent: answer.totals.leftBehind.cpuPercent ?? null,
    memoryBytes: answer.totals.leftBehind.memoryBytes,
  };
  return {
    happier,
    leftBehind,
    everythingElse: attributeMachineUsage(answer.totals, vitals).everythingElse,
  };
}

/**
 * PROC-17: a row takes emphasis when it uses at least one full core (100 ÷ effective CPU capacity percent of the
 * machine) or is left behind. Unknown core counts never emphasise on CPU.
 */
export function isProcessRowEmphasized(
  row: Readonly<{
    cpuPercent: number | null | undefined;
    level?: ProcessOwnershipLevelV1;
  }>,
  cpuCapacityCores: number | null,
): boolean {
  if (row.level === 'left_behind') return true;
  if (
    !cpuCapacityCores ||
    cpuCapacityCores <= 0 ||
    row.cpuPercent === null ||
    row.cpuPercent === undefined
  )
    return false;
  return row.cpuPercent >= 100 / cpuCapacityCores;
}

/** A live sample never reorders rows under the pointer: known rows keep their place, new rows join the end. */
export function mergeStableProcessOrder(
  previous: readonly string[],
  fresh: readonly string[],
): readonly string[] {
  const present = new Set(fresh);
  const kept = previous.filter((key) => present.has(key));
  const known = new Set(kept);
  return [...kept, ...fresh.filter((key) => !known.has(key))];
}

/** Apply a held order: siblings keep their relative place (the Collection flattens by parent in caller order). */
export function applyProcessOrder(
  items: readonly ProcessesItem[],
  order: readonly string[] | null,
): readonly ProcessesItem[] {
  if (!order) return items;
  const rank = new Map(order.map((key, index) => [key, index]));
  return items
    .map((item, index) => ({
      item,
      rank: rank.get(item.key) ?? order.length + index,
    }))
    .sort((left, right) => left.rank - right.rank)
    .map((entry) => entry.item);
}
