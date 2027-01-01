import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import type { InputTypeReferenceV1 } from '../inputs/inputTypes.js';
import { QualifiedConnectedAccountPurposeBindingTargetV1Schema } from '../connect/connectedAccountPurposeBindings.js';
import { QualifiedConnectedAccountRefSchema } from '../connect/qualifiedConnectedAccountPersistence.js';
import { QualifiedConnectedAccountGroupRefSchema, type QualifiedConnectedAccountGroupRef } from '../connect/qualifiedConnectedAccountProjectionsV4.js';
import { buildQualifiedPluginContributionKey } from '../plugins/contributionKey.js';
import { SessionModelSelectionSchema } from '../providers/selection/v2.js';
import { BackendTargetRefV2InputSchema, parseBackendTargetKeyV2, readBackendTargetRefV2 } from '../backends/targets/backendTargetRefV2.js';
import type { ApprovalActionReference } from './actionApprovalPresentation.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A short name may stand for an object only when the object holds nothing the name leaves out. Anything else stays
 * unnamed here, so the presenter lists every member: a permission mode beside an Agent, a revision beside a design.
 */
function holdsOnly(value: Readonly<Record<string, unknown>>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

const MODEL_REF_KEYS = ['source', 'agentTargetKey', 'providerConnectionId', 'modelId'] as const;

/** A model selection (`{ ref: { agentTargetKey, providerConnectionId, modelId } }`) read as the model it chose. */
export function readApprovalModelReference(
  value: unknown,
): ApprovalActionReference | undefined {
  const ref = isRecord(value) && isRecord(value.ref) ? value.ref : null;
  if (
    !ref ||
    typeof ref.modelId !== 'string' ||
    !ref.modelId.trim() ||
    typeof ref.agentTargetKey !== 'string'
  )
    return undefined;
  if (!isRecord(value) || !holdsOnly(value, ['v', 'ref', 'updatedAt', 'updatedAtMs'])) return undefined;
  if (ref.source === 'team_resource') {
    const selection = SessionModelSelectionSchema.safeParse(value);
    if (!selection.success || selection.data.v !== 2 || selection.data.ref.source !== 'team_resource') return undefined;
    return { kind: 'teamModel', id: selection.data.ref.modelId, teamId: selection.data.ref.teamId,
      resourceId: selection.data.ref.resourceId, agentTargetKey: selection.data.ref.agentTargetKey };
  }
  if (
    typeof ref.providerConnectionId === 'string' &&
    ref.providerConnectionId.trim() &&
    holdsOnly(ref, MODEL_REF_KEYS)
  ) {
    return {
      kind: 'providerModel',
      id: ref.modelId,
      connectionId: ref.providerConnectionId,
      agentTargetKey: ref.agentTargetKey,
    };
  }
  return holdsOnly(ref, MODEL_REF_KEYS) && (ref.providerConnectionId === null ||
    ref.providerConnectionId === undefined)
    ? {
        kind: 'agentModel',
        id: ref.modelId,
        agentTargetKey: ref.agentTargetKey,
      }
    : undefined;
}

/** The declared Session model selection shape (a default model, a Session's model) reads as its model, wherever it is carried. */
export function readApprovalDeclaredModelSelection(
  value: unknown,
): ApprovalActionReference | undefined {
  if (!isRecord(value) || !isRecord(value.ref)) return undefined;
  return SessionModelSelectionSchema.safeParse(value).success
    ? readApprovalModelReference(value)
    : undefined;
}

/** An engine choice (`{ agentTarget, modelSelection }`) reads by its model, or by its Agent when it leaves the model to it or names it by key. */
export function readApprovalEngineReference(value: unknown): ApprovalActionReference | undefined {
  if (typeof value === 'string') return readApprovalAgentReference(value);
  if (!isRecord(value) || value.agentTarget === undefined || !holdsOnly(value, ['agentTarget', 'modelSelection'])) return undefined;
  const agent = readApprovalAgentReference(value.agentTarget);
  if (!agent || value.modelSelection == null) return agent;
  const model = readApprovalModelReference(value.modelSelection);
  // The model's name stands for both only when it is that Agent's model.
  return model && 'agentTargetKey' in model && readApprovalAgentReference(model.agentTargetKey)?.id === agent.id ? model : undefined;
}

/** An address of saved content (`{ serverId, artifactId }`, with or without `kind: 'artifact'`), alone or under `ref`, reads by that content's name. */
export function readApprovalArtifactReference(value: unknown): ApprovalActionReference | undefined {
  const ref = isRecord(value) && isRecord(value.ref) && holdsOnly(value, ['ref']) ? value.ref : value;
  return isRecord(ref) && holdsOnly(ref, ['kind', 'serverId', 'artifactId']) && (ref.kind === undefined || ref.kind === 'artifact') && typeof ref.serverId === 'string' && typeof ref.artifactId === 'string' && ref.artifactId.trim()
    ? { kind: 'artifact', id: ref.artifactId } : readApprovalArtifactRevisionReference(ref);
}

/** One revision of saved content of the asking Home (`{ kind: 'artifact', artifactId, revision }`), as a file kept in Happier is addressed. */
function readApprovalArtifactRevisionReference(ref: unknown): ApprovalActionReference | undefined {
  return isRecord(ref) && holdsOnly(ref, ['kind', 'artifactId', 'revision']) && ref.kind === 'artifact' && typeof ref.revision === 'string'
    && typeof ref.artifactId === 'string' && ref.artifactId.trim() ? { kind: 'artifact', id: ref.artifactId, unavailableWithoutName: true } : undefined;
}

function projectApprovalConnectedAccountGroupReference(
  { groupId, service }: QualifiedConnectedAccountGroupRef,
): ApprovalActionReference {
  return { kind: 'connectedAccount', id: groupId, service: buildQualifiedPluginContributionKey(service), pool: true };
}

/**
 * The Account or pool a connected-service binding names (`{ kind: 'group', service, groupId }`), read like a
 * Connected Account reference: by its service and account or pool name, never by its plugin, local and group ids.
 */
export function readApprovalConnectedAccountTarget(
  value: unknown,
): Readonly<{ id: string; reference: ApprovalActionReference }> | undefined {
  if (!isRecord(value) || (value.kind !== 'group' && value.kind !== 'account')) return undefined;
  const target =
    QualifiedConnectedAccountPurposeBindingTargetV1Schema.safeParse(value);
  if (!target.success) return undefined;
  if (target.data.kind === 'group') {
    return { id: target.data.groupId, reference: projectApprovalConnectedAccountGroupReference(target.data) };
  }
  const { accountId, service } = target.data.account;
  return {
    id: accountId,
    reference: {
      kind: 'connectedAccount',
      id: accountId,
      service: buildQualifiedPluginContributionKey(service),
    },
  };
}

/** The exact Connected Account or pool an operand carries, read by its service and account or pool name. */
export function readApprovalConnectedAccountReference(value: unknown): ApprovalActionReference | undefined {
  if (!isRecord(value)) return undefined;
  if ('groupId' in value) {
    const group = QualifiedConnectedAccountGroupRefSchema.safeParse(value);
    return group.success ? projectApprovalConnectedAccountGroupReference(group.data) : undefined;
  }
  if (!holdsOnly(value, ['service', 'accountId'])) return undefined;
  const account = QualifiedConnectedAccountRefSchema.safeParse(value);
  return account.success ? { kind: 'connectedAccount', id: account.data.accountId,
    service: buildQualifiedPluginContributionKey(account.data.service) } : undefined;
}

/**
 * A Provider connection's purpose slots (`{ [purpose]: binding target }`) as the Account or pool each one names.
 * The slot's own title is the Provider's declaration, read by the client through the owner it names here.
 */
export function readApprovalPurposeBindings(
  value: unknown,
  owner: Readonly<{ contributionKey?: string; connectionId?: string }>,
): readonly Readonly<{ purpose: string; id: string; reference: ApprovalActionReference }>[] | undefined {
  if (!isRecord(value)) return undefined;
  const bindings = Object.entries(value).map(([purpose, target]) => {
    const account = readApprovalConnectedAccountTarget(target);
    return account
      ? { purpose, id: account.id, reference: { ...account.reference, purpose: { id: purpose, ...owner } } }
      : null;
  });
  return bindings.length > 0 && bindings.every((binding) => binding !== null) ? bindings : undefined;
}

/**
 * A Saved Secret named by an Action operand: the Provider `savedSecretId` is its reference, and the personal
 * Saved Secret Actions (`secrets.*`) carry its resource id. People read it by its name, never by the id.
 */
export function readApprovalSavedSecretReference(
  actionId: string,
  key: string | undefined,
  value: unknown,
  inputType?: InputTypeReferenceV1,
): ApprovalActionReference | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  if (inputType && 'hostType' in inputType && inputType.hostType === 'savedSecretReference') {
    return { kind: 'savedSecret', id: value.trim() };
  }
  if (key === 'savedSecretId' || key === 'savedSecretRef') return { kind: 'savedSecret', id: value.trim() };
  if (key !== 'secretId') return undefined;
  // Nested operation inputs (notably settings.invoke Voice bindings) carry the canonical shared
  // reference without an input hint. Recognize that value-free namespace here so structured
  // approval entries name the Saved Secret without teaching the generic presenter the operation.
  try {
    if (parseSavedSecretRefV1(value.trim()).kind === 'shared_resource') {
      return { kind: 'savedSecret', id: value.trim() };
    }
  } catch {
    return undefined;
  }
  if (!actionId.startsWith('secrets.')) return undefined;
  try {
    return {
      kind: 'savedSecret',
      id: formatSharedSavedSecretRefV1(value.trim()),
    };
  } catch {
    // An id the reference codec refuses stays literal approval context.
    return undefined;
  }
}

/** An Agent target (a target key or a typed target) read as the Agent it names. */
export function readApprovalAgentReference(value: unknown): ApprovalActionReference | undefined {
  if (typeof value === 'string') {
    if (!value.startsWith('agent:') && !value.startsWith('backend:') && !value.startsWith('acpBackend:')) return undefined;
  } else if (!isRecord(value) || (value.kind !== 'backend' && value.kind !== 'agent' && value.kind !== 'builtInAgent' && value.kind !== 'configuredAcpBackend')) {
    return undefined;
  }
  const target = BackendTargetRefV2InputSchema.safeParse(value);
  if (!target.success) return undefined;
  if (isRecord(value) && !holdsOnly(value, Object.keys(target.data))) return undefined;
  try {
    return { kind: 'agent', id: readBackendTargetRefV2(target.data).backendId };
  } catch {
    // Non-bundled identities are resolved by the host's Agent catalog, not by a protocol registry.
    try {
      const persisted = typeof target.data === 'string' ? parseBackendTargetKeyV2(target.data) : target.data;
      if (persisted.kind === 'agent' && 'identity' in persisted) return { kind: 'agent', id: persisted.definitionId
        ?? `${persisted.identity.pluginId}/${persisted.identity.localId}` };
    } catch { /* Malformed references remain literal approval context. */ }
  }
  return undefined;
}
