import type { AccountLimitsV1 } from './accountPlanV1.js';

/**
 * Which limits a plan comparison prints, and in what order. The ladder in the app and the one on happier.dev name,
 * format and style these facts themselves; this module is the one place that decides WHICH facts a set of plan limits
 * carries, so a limit added here reaches both surfaces and neither keeps its own list.
 */
export const PLAN_FACT_LIMIT_KEY = {
  history: 'sessionRetentionDays',
  subagents: 'subagentRetentionDays',
  toolOutputs: 'toolOutputRetentionDays',
  pins: 'pinnedSessions',
  files: 'artifactStorageBytes',
  machines: 'registeredPersistentMachinesMax',
  agents: 'concurrentInteractiveRuns',
  alwaysOnEvents: 'hostedIngressEventsPerMonth',
  analytics: 'hostedAnalyticsEventsPerMonth',
  cloudComputers: 'cloudComputerHoursPerMonth',
  servers: 'includedManagedServers',
  monitors: 'includedServerMonitors',
  voice: 'voiceMinutesPerMonth',
  voiceSessions: 'voiceConcurrentSessions',
  automationRuns: 'automationConcurrentRuns',
  crawl: 'growthCrawlPagesPerMonth',
  searchConsole: 'growthGscSyncsPerMonth',
  social: 'growthSocialJobsPerMonth',
} as const satisfies Record<string, keyof AccountLimitsV1>;

export type PlanFactId = keyof typeof PLAN_FACT_LIMIT_KEY;

/** A spend-bearing allowance: a positive number is what Happier runs for you; none means you run it yourself. */
export function planFactAllowance(value: number | null | undefined): number {
  return typeof value === 'number' && value > 0 ? value : 0;
}

const someLimits = (all: readonly AccountLimitsV1[], carries: (limits: AccountLimitsV1) => boolean) => all.some(carries);

/** The facts every plan prints the same way: history, files (where there is a file budget), pins, cloud computers, servers, uptime checks and Voice (where a plan runs them). */
export function planPrintFactIds(all: readonly AccountLimitsV1[]): PlanFactId[] {
  const ids: PlanFactId[] = ['history'];
  if (someLimits(all, (limits) => limits.artifactStorageBytes !== null)) ids.push('files');
  ids.push('pins');
  if (someLimits(all, (limits) => planFactAllowance(limits.cloudComputerHoursPerMonth) > 0)) ids.push('cloudComputers');
  if (someLimits(all, (limits) => planFactAllowance(limits.includedManagedServers) > 0)) ids.push('servers');
  if (someLimits(all, (limits) => planFactAllowance(limits.includedServerMonitors) > 0)) ids.push('monitors');
  if (someLimits(all, (limits) => planFactAllowance(limits.voiceMinutesPerMonth) > 0)) ids.push('voice');
  return ids;
}

const HOSTED_FACT_IDS = ['cloudComputers', 'servers', 'monitors', 'alwaysOnEvents', 'voice', 'voiceSessions', 'automationRuns', 'analytics', 'crawl', 'searchConsole', 'social'] as const satisfies readonly PlanFactId[];

/** Every limit these plans carry, for "Compare all features". A capacity row needs a number on some plan; a hosted allowance needs a positive one. */
export function planCompareFactIds(all: readonly AccountLimitsV1[]): PlanFactId[] {
  const ids: PlanFactId[] = ['history', 'subagents'];
  // Tool outputs are kept apart from their session only where the server separates them (0.3).
  if (someLimits(all, (limits) => limits.toolOutputRetentionDays !== null)) ids.push('toolOutputs');
  ids.push('pins');
  if (someLimits(all, (limits) => limits.artifactStorageBytes !== null)) ids.push('files');
  if (someLimits(all, (limits) => typeof limits.registeredPersistentMachinesMax === 'number')) ids.push('machines');
  if (someLimits(all, (limits) => typeof limits.concurrentInteractiveRuns === 'number')) ids.push('agents');
  for (const id of HOSTED_FACT_IDS) {
    const key = PLAN_FACT_LIMIT_KEY[id];
    if (someLimits(all, (limits) => planFactAllowance(limits[key]) > 0)) ids.push(id);
  }
  return ids;
}
