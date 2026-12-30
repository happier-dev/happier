import type { ExecutionRunsBackendSnapshotEntry } from '@/sync/domains/reviews/reviewEngineCatalog';
import { PluginExecutionRunProfileContributionV2Schema, type PluginExecutionRunProfileContributionV2 } from '@happier-dev/protocol/plugins/contributions/executionRunProfiles';
import { PluginSourceCustodyV1Schema, type PluginSourceCustodyV1 } from '@happier-dev/protocol/plugins/runtime/sourceCustody';

export type ExecutionRunProfileCapability = Readonly<{
  id: string;
  intent: string;
  title: string;
  compatibleAgentIds: readonly string[];
  sourceCustody: PluginSourceCustodyV1;
  available: boolean;
  unavailableCode?: string;
  optionsSchema?: PluginExecutionRunProfileContributionV2['optionsSchema'];
  optionsInputHints?: PluginExecutionRunProfileContributionV2['optionsInputHints'];
  estimateAction?: PluginExecutionRunProfileContributionV2['estimateAction'];
  defaults: Readonly<{ retention: string; runClass: string; io: string }>;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readProfileTitle(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (isRecord(value) && typeof value.fallback === 'string' && value.fallback.trim()) return value.fallback.trim();
  return fallback;
}

export function extractExecutionRunsBackendsFromMachineCapabilitiesState(state: any): Record<string, ExecutionRunsBackendSnapshotEntry> | null {
  const snapshot = state?.snapshot?.response;
  const entry = snapshot?.results?.['tool.executionRuns'];
  if (!entry || entry.ok !== true) return null;
  const backends = (entry.data as any)?.backends;
  if (!backends || typeof backends !== 'object') return null;
  return backends as any;
}

/**
 * What the Machine's execution-run capability read has told us so far. `reading` and `unreadable` are
 * both "no answer": only `answered` may say what the Machine offers, and only an answered read that
 * offers nothing is a refusal.
 */
export type ExecutionRunsCapabilityRead = 'reading' | 'unreadable' | 'answered';

export function resolveExecutionRunsCapabilityRead(state: any): ExecutionRunsCapabilityRead {
  if (extractExecutionRunsBackendsFromMachineCapabilitiesState(state) !== null) return 'answered';
  const status = state?.status;
  // A daemon with no capability protocol answers by saying so; that is the Machine not offering it.
  if (status === 'not-supported') return 'answered';
  if (status === 'idle' || status === 'loading') return 'reading';
  return 'unreadable';
}

export function extractExecutionRunProfilesFromMachineCapabilitiesState(state: unknown): readonly ExecutionRunProfileCapability[] {
  const snapshot = isRecord(state) && isRecord(state.snapshot) && isRecord(state.snapshot.response)
    ? state.snapshot.response
    : null;
  const results = snapshot && isRecord(snapshot.results) ? snapshot.results : null;
  const entry = results?.['tool.executionRuns'];
  if (!isRecord(entry) || entry.ok !== true || !isRecord(entry.data)) return Object.freeze([]);
  const rawProfiles = entry.data.executionRunProfiles;
  if (!Array.isArray(rawProfiles)) return Object.freeze([]);

  return Object.freeze(rawProfiles.flatMap((raw): ExecutionRunProfileCapability[] => {
    if (!isRecord(raw)) return [];
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const intent = typeof raw.intent === 'string' ? raw.intent.trim() : '';
    const sourceCustody = PluginSourceCustodyV1Schema.safeParse(raw.sourceCustody);
    const optionsSchema = PluginExecutionRunProfileContributionV2Schema.shape.optionsSchema.safeParse(raw.optionsSchema);
    const optionsInputHints = PluginExecutionRunProfileContributionV2Schema.shape.optionsInputHints.safeParse(raw.optionsInputHints);
    const estimateAction = PluginExecutionRunProfileContributionV2Schema.shape.estimateAction.safeParse(raw.estimateAction);
    const compatibleAgentIds = Array.isArray(raw.compatibleAgents)
      ? raw.compatibleAgents.map((agentId) => typeof agentId === 'string' ? agentId.trim() : '').filter(Boolean)
      : [];
    const defaults = isRecord(raw.defaults) ? raw.defaults : null;
    if (
      !id.includes('/')
      || !intent
      || !sourceCustody.success
      || !optionsSchema.success
      || !optionsInputHints.success
      || compatibleAgentIds.length === 0
      || !defaults
      || typeof defaults.retention !== 'string'
      || typeof defaults.runClass !== 'string'
      || typeof defaults.io !== 'string'
    ) return [];
    return [{
      id,
      intent,
      title: readProfileTitle(raw.title, id),
      compatibleAgentIds: Object.freeze(compatibleAgentIds),
      sourceCustody: sourceCustody.data,
      available: raw.available === true,
      ...(optionsSchema.data ? { optionsSchema: optionsSchema.data } : {}),
      ...(optionsInputHints.data ? { optionsInputHints: optionsInputHints.data } : {}),
      ...(estimateAction.success && estimateAction.data ? { estimateAction: estimateAction.data } : {}),
      ...(typeof raw.unavailableCode === 'string' && raw.unavailableCode.trim()
        ? { unavailableCode: raw.unavailableCode.trim() }
        : {}),
      defaults: Object.freeze({
        retention: defaults.retention,
        runClass: defaults.runClass,
        io: defaults.io,
      }),
    }];
  }));
}
