import {
  resolveCapabilityApplyTimingV1, type CapabilityApplyTimingSessionInputV1,
} from '../../reach/capabilityApplyTimingV1.js';
import {
  readCapabilitySelectionApplyV1, readPendingCapabilityApplyV1,
  readSessionCapabilitySelectionFromMetadataV1, writeSessionCapabilitySelectionToMetadataV1,
} from '../../reach/sessionCapabilityMetadataV1.js';
import type { SessionCapabilitiesGetOutputV1, SessionCapabilitiesSetInputV1, SessionCapabilitiesSetOutputV1 } from '../specs/sessionCapabilities.js';
import { isMachineRpcTimeoutError, readRpcErrorCode } from '../../rpc/errors.js';
import type { ActionExecutorContext } from './types.js';
import { withActionFailureCauseDiagnostic } from './actionFailureDiagnostic.js';
import { SessionStartToolServersResponseV1Schema } from '../../sessions/control/sessionStartToolServersV1.js';
import { applySessionSelectionV1, areSessionCapabilitySelectionsEquivalentV1, readSessionCapabilityOverrideV1, setSessionCapabilitySelectionItemV1 } from '../../reach/sessionCapabilitySelectionV1.js';
import { createActionRefusalDetailsV1 } from '../actionRefusalDiagnostic.js';

export type SessionCapabilitiesActionSnapshotV1 = Readonly<{ metadata: object }> & CapabilityApplyTimingSessionInputV1;
export type SessionCapabilitiesActionPortV1 = Readonly<{
  readSession: (input: Readonly<{ sessionId: string; serverId?: string }>, context: ActionExecutorContext) => Promise<SessionCapabilitiesActionSnapshotV1 | null>;
  resolveItem: (input: Readonly<{ kind: SessionCapabilitiesSetInputV1['kind']; id: string; sessionId: string; serverId?: string }>, context: ActionExecutorContext) => Promise<string | null>;
  writeMetadata: (input: Readonly<{ sessionId: string; serverId?: string; update: (metadata: object) => object }>, context: ActionExecutorContext) => Promise<'updated' | 'conflict'>;
}>;

/** A Machine reports a refusal as a thrown call error or as its answer. */
function readReportedCode(failure: unknown): unknown {
  return readRpcErrorCode(failure)
    ?? (failure && typeof failure === 'object' ? Reflect.get(failure, 'errorCode') ?? Reflect.get(failure, 'code') : undefined);
}

/** A preview deadline says nothing about whether its Session still exists. */
export function resolveSessionCapabilitiesGetFailureV1(error: unknown): Extract<SessionCapabilitiesGetOutputV1, { ok: false }> {
  return { ok: false, code: isMachineRpcTimeoutError(error) || readReportedCode(error) === 'RPC_REQUEST_TIMEOUT' ? 'preview_timeout' : 'session_unavailable' };
}

/**
 * A computer refuses its own preview to a person whose work it only runs. Then the Session names the servers that
 * person's start brought. Without an answer, also from an older computer, the refusal stands.
 */
export async function readSessionCapabilitiesWithoutPreviewV1(input: Readonly<{
  failure: unknown;
  readSession: () => Promise<SessionCapabilitiesActionSnapshotV1 | null>;
  readStartToolServers: () => Promise<unknown>;
}>): Promise<SessionCapabilitiesGetOutputV1> {
  const refused = resolveSessionCapabilitiesGetFailureV1(input.failure);
  if (readReportedCode(input.failure) !== 'agent_isolation_unavailable') return refused;
  const answer = SessionStartToolServersResponseV1Schema.safeParse(await input.readStartToolServers());
  if (!answer.success || !answer.data.ok) return refused;
  const session = await input.readSession();
  if (!session) return { ok: false, code: 'not_found' };
  const { metadata } = session;
  const selection = readSessionCapabilitySelectionFromMetadataV1(metadata);
  const pendingApply = readPendingCapabilityApplyV1(metadata);
  const applied = readCapabilitySelectionApplyV1(metadata);
  const detail = pendingApply.mcp ? applied.mcp : applied.skills;
  const items = answer.data.servers.map(({ id, name }): Extract<SessionCapabilitiesGetOutputV1, { ok: true }>['mcp']['items'][number] => {
    const override = readSessionCapabilityOverrideV1(selection, 'mcp_server', id);
    // The start already applied the person's rules, so each server it brought is on.
    const { selected, reason } = applySessionSelectionV1({ reach: { enabled: true, decidedBy: null }, selectable: true,
      forceIncluded: override === 'on', forceExcluded: override === 'off', managedEnabled: selection.mcp?.managedServersEnabled !== false });
    return { kind: 'mcp_server', id, name, source: 'catalog', selected, selectable: true, reachEnabled: true, decidedBy: null,
      reason: reason === 'no_rule' ? 'rule_on' : reason, sessionOverride: override === 'on' ? 'added' : override === 'off' ? 'removed' : null };
  });
  // One the person turned off isn't missing.
  const notStarted = answer.data.servers.flatMap(({ id, name, code }, index) => code && items[index]?.selected
    ? [{ kind: 'mcp_server' as const, name, itemId: id, code }] : []);
  return {
    ok: true,
    mcp: { items, ...(notStarted.length > 0 ? { notice: { v: 1, items: notStarted } } : {}) },
    skills: { items: [], plan: { plan: 'none', items: [], nativeDisables: [], diagnostics: [] } },
    skillsUnavailable: true,
    pendingApply: { ...pendingApply, ...(detail ? { reason: detail.reason, ...(detail.restartBy ? { restartBy: detail.restartBy } : {}) } : {}) },
    applyTiming: { mcp: resolveCapabilityApplyTimingV1({ ...session, kind: 'mcp_server' }), skills: resolveCapabilityApplyTimingV1({ ...session, kind: 'skill' }) },
  };
}

/** Opaque ids win over display names; a duplicate name must never pick an arbitrary item. */
export function resolveSessionCapabilityItemIdentityV1(items: readonly Readonly<{ id: string; name: string }>[], idOrName: string): string | null {
  const exact = items.find(item => item.id === idOrName);
  if (exact) return exact.id;
  const named = items.filter(item => item.name === idOrName);
  return named.length === 1 ? named[0]!.id : null;
}

/** All Session include/exclude writes, including D26 creates, use this operation and the metadata codec. */
export async function setSessionCapabilityV1(input: Readonly<{
  port: SessionCapabilitiesActionPortV1; request: SessionCapabilitiesSetInputV1; context: ActionExecutorContext;
}>): Promise<SessionCapabilitiesSetOutputV1> {
  const { port, request, context } = input;
  const address = { sessionId: request.sessionId, ...(context.serverId ? { serverId: context.serverId } : {}) };
  let snapshot: SessionCapabilitiesActionSnapshotV1 | null;
  try { snapshot = await port.readSession(address, context); }
  catch (error) {
    context.signal?.throwIfAborted();
    return withActionFailureCauseDiagnostic({ ok: false as const, code: 'session_unavailable' as const }, error, 'session.capabilities.read');
  }
  if (!snapshot) return { ok: false, ...createActionRefusalDetailsV1('not_found', 'session_absent') };
  const applyTiming = resolveCapabilityApplyTimingV1({ ...snapshot, kind: request.kind });
  if (applyTiming.t === 'new_sessions_only') return { ok: false, code: 'applies_to_new_sessions_only' };
  let id: string | null;
  try { id = await port.resolveItem({ ...address, kind: request.kind, id: request.id }, context); }
  catch (error) {
    context.signal?.throwIfAborted();
    return withActionFailureCauseDiagnostic({ ok: false as const, code: 'session_unavailable' as const }, error, 'session.capabilities.resolve');
  }
  if (!id) return { ok: false, ...createActionRefusalDetailsV1('not_found', 'capability_identity_unresolved') };
  const current = readSessionCapabilitySelectionFromMetadataV1(snapshot.metadata);
  const previous = readSessionCapabilityOverrideV1(current, request.kind, id);
  const written = await port.writeMetadata({ ...address, update: metadata => {
    const latest = readSessionCapabilitySelectionFromMetadataV1(metadata);
    // Runtime acknowledgments may advance the tuple while identity resolution is pending.
    // Preserve those fields, but never overwrite an intervening desired-selection edit.
    if (!areSessionCapabilitySelectionsEquivalentV1(current, latest)) {
      throw Object.assign(new Error('Session capability selection changed'), { code: 'conflict' });
    }
    const selection = setSessionCapabilitySelectionItemV1(latest, request.kind, id, request.state);
    return writeSessionCapabilitySelectionToMetadataV1(metadata,
      request.kind === 'mcp_server' ? { mcp: selection.mcp } : { skills: selection.skills }, { sessionActive: snapshot.sessionRunning });
  } }, context);
  return written === 'conflict' ? { ok: false, code: 'conflict' }
    : { ok: true, state: request.state, previous, applyTiming };
}
