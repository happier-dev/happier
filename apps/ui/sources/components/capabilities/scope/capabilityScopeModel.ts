import type { ReachPlaceV1 } from '@happier-dev/protocol/reach/reachPlaceV1';
import type {
  ReachRuleV1,
  ReachRulesV1,
} from '@happier-dev/protocol/reach/reachRuleV1';
import {
  MIGRATED_STACK_RULE_ID_PREFIX_V1,
  type ReachRulesChangeV1,
} from '@happier-dev/protocol/reach/reachRulesChangeV1';
import {
  resolveReachV1,
  type ReachContextV1,
  type ReachDecisionV1,
} from '@happier-dev/protocol/reach/resolveReachV1';

import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import type { WhereItsOnNames } from '@/components/capabilities/where/whereItsOnPresentation';

/**
 * The model behind the "Skills and MCP servers" section a machine page and a project page share: what one
 * switch reads, what it writes, and the words under it. Rule precedence stays P2's `resolveReachV1`; this file
 * only asks it the question for the page's place and turns the answer into one switch.
 */

/** The place a section sets rules for: the machine page's machine, or the Project's Account place. */
export type ScopePlace =
  | Readonly<{ t: 'machine'; machineId: string }>
  | Readonly<{ t: 'project'; projectKey: string }>;

/** A machine the place covers: itself on a machine page, each checkout's machine on a project page. */
export type ScopeMachine = Readonly<{
  machineId: string;
  platform: 'win32' | 'posix' | null;
  agentIds: readonly string[];
}>;

/**
 * The covered machines that need their own "not answering" note. A page that already announces its
 * checkout's machine (Project pages) says that cause once, so the section only names the others.
 */
export function machinesNeedingOfflineNote<T extends Readonly<{ machineId: string; offline?: boolean }>>(
  covered: readonly T[],
  announcedMachineId: string | null,
): T[] {
  return covered.filter((machine) => machine.offline && machine.machineId !== announcedMachineId);
}

/**
 * The covered machine the lists wait on, and whether the page above already says it is not answering. A machine
 * the page announces is stated once there, so the lists only inherit it; any other offline machine is the one the
 * lists name themselves.
 */
export function listsWaitOnMachine<T extends Readonly<{ machineId: string; offline?: boolean }>>(
  covered: readonly T[],
  announcedMachineId: string | null,
): Readonly<{ machine: T; announced: boolean }> | null {
  const offline = covered.filter((machine) => machine.offline);
  const own = machinesNeedingOfflineNote(offline, announcedMachineId)[0];
  if (own) return { machine: own, announced: false };
  const announced = offline[0];
  return announced ? { machine: announced, announced: true } : null;
}

type Cell = Readonly<
  { machineId: string; agentId: string | null } & ReachDecisionV1
>;

export type ScopeRead = Readonly<{
  /** The agent-general state at every machine the place covers; one machine off reads Off. */
  on: boolean;
  /** Agent-general decisions, one per covered machine (a project with no checkout has one without a machine). */
  general: readonly Cell[];
  /** Per installed Agent and machine, so the words can name the ones that differ. */
  agents: readonly Cell[];
  /** A rule here (agent-general or Agent-qualified) already exists at the place itself. */
  hasRuleHere: boolean;
}>;

const NO_MACHINE: ScopeMachine = {
  machineId: '',
  platform: null,
  agentIds: [],
};

function contexts(
  place: ScopePlace,
  machines: readonly ScopeMachine[],
): readonly ScopeMachine[] {
  if (place.t === 'machine')
    return machines.filter((machine) => machine.machineId === place.machineId);
  return machines.length > 0 ? machines : [NO_MACHINE];
}

function contextFor(
  place: ScopePlace,
  machine: ScopeMachine,
  agentId: string | null,
): ReachContextV1 {
  return {
    machineId: machine.machineId,
    machinePlatform: machine.platform,
    directory: null,
    projectKey: place.t === 'project' ? place.projectKey : null,
    agentId,
  };
}

function isHere(target: ReachPlaceV1, place: ScopePlace): boolean {
  return place.t === 'machine'
    ? target.t === 'machine' && target.machineId === place.machineId
    : target.t === 'project' && target.projectKey === place.projectKey;
}

export function readScope(
  rules: ReachRulesV1,
  place: ScopePlace,
  machines: readonly ScopeMachine[],
  resolve: typeof resolveReachV1 = resolveReachV1,
): ScopeRead {
  const covered = contexts(place, machines);
  const general = covered.map((machine): Cell => ({
    machineId: machine.machineId,
    agentId: null,
    ...resolve(rules, contextFor(place, machine, null)),
  }));
  const agents = covered.flatMap((machine) =>
    machine.agentIds.map((agentId): Cell => ({
      machineId: machine.machineId,
      agentId,
      ...resolve(rules, contextFor(place, machine, agentId)),
    })),
  );
  return {
    on: general.length > 0 && general.every((cell) => cell.enabled),
    general,
    agents,
    hasRuleHere: rules.some((rule) => isHere(rule.target, place)),
  };
}

/**
 * The write a flip requests: only the agent-general rule at the place, so an Agent exception keeps holding.
 * The place's rule is dropped (`inherit`) only when the broader rules already give the requested state on every
 * machine the place covers; otherwise it stays explicit, so a project switch never leans on one machine's answer.
 */
export function scopeWrite(
  rules: ReachRulesV1,
  place: ScopePlace,
  machines: readonly ScopeMachine[],
  requestedOn: boolean,
  resolve: typeof resolveReachV1 = resolveReachV1,
): ReachRulesChangeV1 {
  const broader = rules.filter(
    (rule) => !(rule.agentId === undefined && isHere(rule.target, place)),
  );
  const inherit = contexts(place, machines).every(
    (machine) =>
      resolve(broader, contextFor(place, machine, null)).enabled ===
      requestedOn,
  );
  return {
    kind: 'write',
    write: { place, state: inherit ? 'inherit' : requestedOn ? 'on' : 'off' },
  };
}

function describeGeneralScope(read: ScopeRead, place: ScopePlace, names: WhereItsOnNames): string {
  let hasEnabled = false;
  let hasDisabled = false;
  const seen = new Set<string>();
  const onMachineIds: string[] = [];
  const offMachineIds: string[] = [];
  for (let i = 0; i < read.general.length; i += 1) {
    const cell = read.general[i]!;
    if (cell.enabled) hasEnabled = true;
    else hasDisabled = true;
    const id = cell.machineId;
    if (!seen.has(id)) {
      seen.add(id);
      if (cell.enabled) onMachineIds.push(id);
      else offMachineIds.push(id);
    }
  }
  if (hasEnabled && hasDisabled) {
    const onNames = onMachineIds.map(names.machineName);
    const offNames = offMachineIds.map(names.machineName);
    return `${t('capabilities.scopeSection.onOn', { machines: joinList(onNames) })} · ${t('capabilities.scopeSection.notOn', { machines: joinList(offNames) })}`;
  }
  const decided = read.general[0]?.decidedBy ?? null;
  if (decided === null) return t(hasEnabled ? 'capabilities.where.everywhere' : 'capabilities.where.off');
  const enabled = read.general[0]!.enabled;
  if (decided.target === 'allMachines')
    return enabled
      ? t('capabilities.where.everywhere')
      : t('capabilities.where.off');
  if (decided.target === 'project' && place.t === 'project') {
    return t(enabled ? 'capabilities.scopeSection.onIn' : 'capabilities.scopeSection.offIn', { place: names.projectName(place.projectKey) });
  }
  return t(
    enabled
      ? 'capabilities.scopeSection.onForPlace'
      : 'capabilities.scopeSection.offForPlace',
    { place: names.machineName(read.general[0]!.machineId) },
  );
}

/** Describe every Agent exception against its own machine's general decision, without changing the switch. */
export function describeScope(read: ScopeRead, place: ScopePlace, names: WhereItsOnNames): string {
  const base = describeGeneralScope(read, place, names);
  if (read.agents.length === 0) return base;
  const general = new Map<string, boolean>();
  let generalHasTrue = false;
  let generalHasFalse = false;
  for (let i = 0; i < read.general.length; i += 1) {
    const cell = read.general[i]!;
    general.set(cell.machineId, cell.enabled);
  }
  for (const enabled of general.values()) {
    if (enabled) generalHasTrue = true;
    else generalHasFalse = true;
  }
  const differing: Cell[] = [];
  const differingByMachine = new Map<string, Cell[]>();
  for (let i = 0; i < read.agents.length; i += 1) {
    const cell = read.agents[i]!;
    if (cell.enabled !== general.get(cell.machineId)) {
      differing.push(cell);
      const cells = differingByMachine.get(cell.machineId);
      if (cells) cells.push(cell);
      else differingByMachine.set(cell.machineId, [cell]);
    }
  }
  if (differing.length === 0) return base;

  const describeAgents = (cells: readonly Cell[]) => [true, false].flatMap((enabled) => {
    const ids = [...new Set(cells.filter((cell) => cell.enabled === enabled).map((cell) => cell.agentId!))];
    return ids.length ? [t(enabled ? 'capabilities.scopeSection.onFor' : 'capabilities.scopeSection.notFor',
      { agents: joinList(names.agentNames(ids)) })] : [];
  }).join(' · ');
  const agentStates = new Map<string, boolean>();
  let agentsUniform = true;
  for (const cell of read.agents) {
    if (agentStates.has(cell.agentId!) && agentStates.get(cell.agentId!) !== cell.enabled) agentsUniform = false;
    agentStates.set(cell.agentId!, cell.enabled);
  }
  if (!(generalHasTrue && generalHasFalse) && agentsUniform) {
    // Keep the familiar mixed-Agent sentence, but retain the baseline when every installed Agent differs.
    return new Set(agentStates.values()).size > 1
      ? describeAgents(read.agents) : `${base} · ${describeAgents(differing)}`;
  }
  const clauses = [...differingByMachine].map(([machineId, exceptions]) =>
    `${names.machineName(machineId)}: ${describeAgents(exceptions)}`);
  return [base, ...clauses].join(' · ');
}

/** At most this many rows a sheet shows; "All n" opens the rest. */
export const SCOPE_ROW_LIMIT = 4;

export type ScopeRowKey = Readonly<{
  id: string;
  name: string;
  hasRuleHere: boolean;
  problem: boolean;
}>;

/** Rules set here first, then problems and masks, then by name. */
export function orderScopeRows<T extends ScopeRowKey>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      Number(b.hasRuleHere) - Number(a.hasRuleHere) ||
      Number(b.problem) - Number(a.problem) ||
      a.name.localeCompare(b.name),
  );
}

/** Items that still carry a rule migrated for this Project (P2's id prefix; no stored flag). */
export function migratedProjectRuleItems<
  T extends Readonly<{ rules: readonly Pick<ReachRuleV1, 'id'>[] }>,
>(items: readonly T[], projectKey: string): T[] {
  const prefix = `${MIGRATED_STACK_RULE_ID_PREFIX_V1}project:${projectKey}:`;
  return items.filter((item) =>
    item.rules.some((rule) => rule.id.startsWith(prefix)),
  );
}
