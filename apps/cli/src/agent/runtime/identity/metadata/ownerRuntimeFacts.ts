import { SessionGoalAdmittedPersonAnswerV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { z } from 'zod/mini';

import { applyPreviousOwnWorkEnd } from './sessionLifecycle';
import { refuseDeferredNativeGoal } from '@/session/goalControls/deferredNativeGoal';

import { SessionGoalConditionMutationV1Schema, SessionGoalExpectedRevisionV1Schema, SessionWorkStateGetResponseV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { SESSION_GOAL_CONDITIONS_OPEN, SESSION_GOAL_REVISION_CONFLICT } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { readSessionModesMetadata, SessionOwnerModeCatalogV2Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { applySessionRuntimeModes } from '@/agent/runtime/controls/sessionRuntimeModesPublisher';
import { applySessionControlsMetadata } from '@/agent/runtime/controls/publishSessionControlsMetadataBestEffort';
import { SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionCapabilityAgentFactsV1Schema } from '@happier-dev/protocol/reach/capabilityApplyTimingV1';
import { SessionActiveModelSelectionSchema } from '@happier-dev/protocol/providers/selection/v2';
import { SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { SessionStateAcpConfigOptionValueSchema } from '@happier-dev/protocol/sessions/state/valueSchemas/acpConfigOption';
import {
  SessionGoalApplicationFailureV1Schema,
  SessionGoalControlFailureV1Schema,
  SessionWorkStateIdentifierV1Schema,
  SessionWorkStateItemKindV1Schema,
  SessionWorkStateItemV1Schema,
  SessionWorkStateTruncationV1Schema,
} from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import {
  buildSessionRollbackRangesV1,
  readSessionRollbackRangesV1FromMetadata,
  SessionRollbackRangeV1Schema,
  type SessionRollbackRangeV1,
} from '@happier-dev/protocol/sessions/metadata/sessionRollbackRangesV1';
import { SessionLifecycleStateReasonSchema } from '@happier-dev/protocol/sessions/control/sessionLifecycleStateReason';
import { ProviderBoundModelRefSchema } from '@happier-dev/protocol/providers/selection/v1';
import { SessionModelRefSchema } from '@happier-dev/protocol/providers/selection/v2';
import {
  leaveAcpSessionModeIntentSessionMetadata,
  applyPermissionModeIntentSessionMetadata,
  applyProviderSessionIdSessionMetadata,
  applyAcpConfigOptionIntentSessionMetadata,
  clearModelIntentSessionMetadata,
  createModelIntentMetadataCasCandidate,
  createModelIntentV2MetadataCasCandidate,
} from '@happier-dev/agents/session/state/metadataWriters';

import { readAcpConfigOptionIntentFromMetadata, readAcpSessionModeIntentFromMetadata, readModelIntentUpdatedAtFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { SessionTerminalMetadataSchema } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import { NonBlankOpaqueIdentifierSchema } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { getAgentResumeConfig } from '@happier-dev/agents/manifest';
import { PERMISSION_INTENTS } from '@happier-dev/agents/types';
import { parsePermissionIntentAlias } from '@happier-dev/agents/permissions';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';

import { SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY, SessionStateUsageLimitRecoveryValueSchema,
  readSessionUsageLimitRecoveryFromMetadata } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { SessionRoleConfigurationV1Schema, writeSessionRoleConfigurationV1ToMetadata } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { applySessionRoleEditToMetadata, SessionRoleEditSchema } from '@happier-dev/protocol/prompts/roles/sessionRoleEditV1';
import { TurnIdSchema } from '@happier-dev/protocol/sessions/idsV1';
import { SessionApprovalProfilePolicyV1Schema } from '@happier-dev/protocol/actions/approvalProfileActionRowV1';
import { RequesterActionChoicesV1Schema } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { mergeUsageLimitRecoveryFieldIntoMetadata } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryFieldIntoMetadata';
import { isPendingUsageLimitRecoveryStatus } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import { matchesCurrentBinding } from '@/session/usageLimitRecoveryControls/usageLimitRecoverySelectedAuth';
import { clearTerminalControlServiceabilityProjection } from '@/daemon/startup/terminalControlServiceabilityProjection';
import { TERMINAL_MODES } from '@/terminal/runtime/terminalConfig';
import type { Metadata } from '@/api/types';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import {
  applySessionWorkStateSourcePublication,
  type SessionWorkStateSourcePublication,
} from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionWorkStateMerge';
import { applyCapabilitySelectionApply, CapabilitySelectionApplyFactSchema } from '@/agent/runtime/capabilitySelectionApply';
import {
  parseSessionAgentActivityHeadlineV1,
  readSessionAgentActivityHeadlineFromMetadata,
  SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY,
  type SessionAgentActivityHeadlineV1,
} from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { buildSessionAgentActivityHeadline } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineBuild';
import { SessionAgentActivityEntryV1Schema } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityEntryV1';
import { isTerminalAgentActivityStatus } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityStatusV1';
import {
  SessionActivityHeadlineBundleV1Schema,
  type SessionActivityHeadlineBundleV1,
} from '@happier-dev/protocol/sessions/work/sessionActivityHeadlineBundleV1';

const runtime = SessionOwnerMetadataV1Schema.shape.runtime._zod.def.innerType.shape;
export const SessionGoalConditionsWriteResultSchema = z.union([
  asHostProtocolZod(SessionWorkStateGetResponseV1Schema),
  z.strictObject({ ok: z.literal(false), errorCode: z.enum([SESSION_GOAL_REVISION_CONFLICT, SESSION_GOAL_CONDITIONS_OPEN, 'goal_objective_required', 'invalid_parameters']) }),
]);
export type SessionGoalConditionsWriteResult = z.infer<typeof SessionGoalConditionsWriteResultSchema>;

export const SessionOwnerRuntimeFactsSchema = z.strictObject({
  goalConditions: z.optional(z.union([
    z.strictObject({
      completeByPerson: z.literal(true),
      expectedRevision: asHostProtocolZod(SessionGoalExpectedRevisionV1Schema),
    }),
    z.strictObject({
      /** Review conditions the Session has just read as met for the person this completion acts for. */
      metReviewConditionIds: z.array(z.string().check(z.minLength(1))),
      expectedRevision: asHostProtocolZod(SessionGoalExpectedRevisionV1Schema),
    }),
    z.strictObject({ conditionAnswer: asHostProtocolZod(SessionGoalAdmittedPersonAnswerV1Schema) }),
    z.strictObject({
      conditions: z.optional(asHostProtocolZod(SessionGoalConditionMutationV1Schema.shape.conditions)),
      conditionChangeReason: z.optional(asHostProtocolZod(SessionGoalConditionMutationV1Schema.shape.conditionChangeReason)),
      expectedRevision: z.optional(asHostProtocolZod(SessionGoalExpectedRevisionV1Schema)),
    }),
  ])),
  /** The same facts an owner-capable runner writes through applyActiveModelFacts. */
  activeModel: z.optional(z.strictObject({
    modelId: z.string().check(z.minLength(1)),
    activeSelectionV1: z.nullable(asHostProtocolZod(SessionActiveModelSelectionSchema)),
    sessionBindingMetadata: z.nullable(asHostProtocolZod(SessionProviderBindingMetadataV1Schema)),
  })),
  /** The exact effort intent the new Provider model could not carry. */
  discardedReasoningEffort: z.optional(asHostProtocolZod(z.pick(SessionStateAcpConfigOptionValueSchema, { value: true, updatedAt: true }))),
  /** Native observations are merged against the retained owner catalog at the writer. */
  nativeModes: z.optional(z.strictObject({
    agentId: asHostProtocolZod(SessionOwnerModeCatalogV2Schema.shape.agentId),
    modes: z.nullable(asHostProtocolZod(SessionOwnerModeCatalogV2Schema.shape.availableModes)),
    currentModeId: z.optional(asHostProtocolZod(SessionOwnerModeCatalogV2Schema.shape.currentModeId)),
    observedAt: z.optional(asHostProtocolZod(SessionOwnerModeCatalogV2Schema.shape.updatedAt)),
  })),
  previousOwnWorkEndedAtMs: z.optional(asHostProtocolZod(runtime.previousOwnWorkEndedAtMs._zod.def.innerType)),
  capabilitySelection: z.optional(asHostProtocolZod(SessionCapabilityAgentFactsV1Schema)),
  agentRuntimeCapabilitiesV1: z.optional(z.nullable(asHostProtocolZod(runtime.agentRuntimeCapabilitiesV1._zod.def.innerType))),
  agentRuntimeFacetsV1: z.optional(z.nullable(asHostProtocolZod(runtime.agentRuntimeFacetsV1._zod.def.innerType))),
  /** Native catalogs stay in the private owner layer; the daemon seals protected-runner observations. */
  catalog: z.optional(z.strictObject({
    slashCommands: z.optional(asHostProtocolZod(runtime.slashCommands)),
    slashCommandDetails: z.optional(asHostProtocolZod(runtime.slashCommandDetails)),
    sessionConfigOptionsV1: z.optional(asHostProtocolZod(runtime.sessionConfigOptionsV1)),
  })),
  /** The terminal host this runner bound; written at the first message, after Open. */
  terminal: z.optional(asHostProtocolZod(runtime.terminal._zod.def.innerType)),
  /** One work-state source's normalized publication (goals, todos, tasks); the daemon merges it. */
  workState: z.optional(z.strictObject({
    sourceKey: z.string().check(z.minLength(1)),
    sourceFamily: z.string().check(z.minLength(1)),
    goalControl: z.optional(z.enum(['set', 'clear'])),
    itemKinds: z.readonly(z.array(asHostProtocolZod(SessionWorkStateItemKindV1Schema)).check(z.minLength(1))),
    agentId: z.string().check(z.minLength(1)),
    observedAtMs: z.number().check(z.int(), z.nonnegative()),
    items: z.readonly(z.array(asHostProtocolZod(SessionWorkStateItemV1Schema))),
    primaryItemId: z.nullable(z.string().check(z.minLength(1))),
    truncation: z.optional(asHostProtocolZod(SessionWorkStateTruncationV1Schema)),
    transcriptSeq: z.optional(z.number().check(z.int(), z.nonnegative())),
  })),
  /** A refused attempt to apply the persisted native Goal, keyed to its saved revision. */
  deferredGoalRefusal: z.optional(z.strictObject({
    goalId: asHostProtocolZod(SessionWorkStateItemV1Schema.shape.id),
    revision: z.optional(asHostProtocolZod(SessionWorkStateIdentifierV1Schema)),
    errorCode: asHostProtocolZod(SessionGoalApplicationFailureV1Schema.shape.errorCode),
    goalControlFailure: z.optional(asHostProtocolZod(SessionGoalControlFailureV1Schema)),
    updatedAt: z.number().check(z.int(), z.nonnegative()),
  })),
  /** The wait this runner's limit started, or the new turn that ends one; the daemon keeps the wait. */
  usageLimitRecovery: z.optional(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('set'), value: asHostProtocolZod(SessionStateUsageLimitRecoveryValueSchema) }),
    z.strictObject({
      kind: z.literal('supersede'),
      turnId: asHostProtocolZod(TurnIdSchema),
      observedAt: z.number().check(z.int(), z.nonnegative()),
    }),
  ])),
  /** The Agent's compact activity headlines; both keys are replaced together. */
  activityHeadline: z.optional(asHostProtocolZod(SessionActivityHeadlineBundleV1Schema)),
  runHelperActivity: z.optional(z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('observe'),
      backendId: z.string().check(z.trim(), z.minLength(1)),
      entry: asHostProtocolZod(SessionAgentActivityEntryV1Schema).check(z.refine(
        entry => entry.kind === 'subagent' && Boolean(entry.runId),
      )),
    }),
    z.strictObject({
      kind: z.literal('settle'),
      runId: asHostProtocolZod(NonBlankOpaqueIdentifierSchema),
      updatedAt: z.number().check(z.int(), z.nonnegative()),
    }),
  ])),
  /** Ranges a conversation rollback just removed; the daemon appends them. */
  rollbackRanges: z.optional(z.strictObject({
    ranges: z.array(asHostProtocolZod(SessionRollbackRangeV1Schema)).check(z.minLength(1)),
  })),
  /** One capability-selection marker write; the daemon runs its compare against the current owner layer. */
  capabilitySelectionApply: z.optional(CapabilitySelectionApplyFactSchema),
  /** The runner's clean exit; the daemon writes it only while this runner is still the Session's current one. */
  lifecycleExit: z.optional(z.strictObject({
    stoppedAt: z.number().check(z.int(), z.nonnegative()),
    reason: z.optional(asHostProtocolZod(SessionLifecycleStateReasonSchema)),
  })),
  /** A terminal attachment this runner retired; a newer attachment in the metadata wins. */
  terminalRetirement: z.optional(z.strictObject({
    attachmentId: z.string().check(z.minLength(1), z.maxLength(2_000)),
    retiredAt: z.number().check(z.int(), z.nonnegative()),
    terminalMode: z.enum(TERMINAL_MODES),
  })),
  /** The Agent's new native Session id (for example after /clear); the writer derives its key from the Session's Agent. */
  nativeResumeIdentity: z.optional(z.strictObject({
    providerSessionId: asHostProtocolZod(NonBlankOpaqueIdentifierSchema),
  })),
  /** The person's permission choice, completion of their matching Mode, or both. */
  permissionModeIntent: z.optional(z.strictObject({
    permissionMode: z.optional(z.enum(PERMISSION_INTENTS)),
    updatedAt: asHostProtocolZod(runtime.permissionModeUpdatedAt._zod.def.innerType),
    completedMode: z.optional(z.strictObject({
      modeId: asHostProtocolZod(NonBlankOpaqueIdentifierSchema),
      updatedAt: asHostProtocolZod(runtime.permissionModeUpdatedAt._zod.def.innerType),
    })),
  }).check(z.refine(fact => fact.permissionMode !== undefined || fact.completedMode !== undefined))),
  /** A changed Role of the Session: one edit, or the configuration a lead copied to it. */
  sessionRoles: z.optional(z.union([
    z.strictObject({ edit: asHostProtocolZod(SessionRoleEditSchema) }),
    z.strictObject({ configuration: asHostProtocolZod(SessionRoleConfigurationV1Schema) }),
  ])),
  /** A model-intent write's input; its compare-and-set runs where the owner metadata is read. */
  modelIntent: z.optional(z.union([z.strictObject({
    selection: asHostProtocolZod(SessionModelRefSchema),
    expected: z.optional(z.strictObject({
      selection: asHostProtocolZod(ProviderBoundModelRefSchema),
      updatedAt: z.number().check(z.nonnegative()),
    })),
    requiredBefore: z.optional(asHostProtocolZod(ProviderBoundModelRefSchema)),
    /** One past this runner's last accepted intent, so its own writes stay ordered. */
    notBefore: z.number().check(z.int(), z.nonnegative()),
  }), z.strictObject({
    selection: z.null(),
    expected: z.strictObject({
      selection: asHostProtocolZod(ProviderBoundModelRefSchema),
      updatedAt: z.number().check(z.nonnegative()),
    }),
    notBefore: z.number().check(z.int(), z.nonnegative()),
  })])),
  /** The Off and Ask choices the person's own App or terminal sent; the daemon keeps them for all their Sessions here. */
  actionChoices: z.optional(asHostProtocolZod(RequesterActionChoicesV1Schema)),
  approvalProfile: z.optional(z.nullable(asHostProtocolZod(SessionApprovalProfilePolicyV1Schema))),
  automaticUsageLimitWait: z.optional(z.boolean()),
});

/** The work state is the merge input itself, so a runner hands over its readonly publication unchanged. */
export type SessionOwnerRuntimeFacts = Omit<z.infer<typeof SessionOwnerRuntimeFactsSchema>, 'workState'>
  & Readonly<{ workState?: SessionWorkStateSourcePublication | undefined }>;
export type SessionOwnerRuntimeFactsReceipt = Readonly<{
  modelIntent?: Readonly<{ accepted: boolean; updatedAt: number | null }>;
  goalConditions?: SessionGoalConditionsWriteResult;
}>;
export type PublishSessionOwnerRuntimeFacts = (facts: SessionOwnerRuntimeFacts) => Promise<SessionOwnerRuntimeFactsReceipt | void>;

type ModelMutationScope = NonNullable<Parameters<typeof createModelIntentMetadataCasCandidate>[0]['ownerScope']>;

/**
 * The one model-intent compare-and-set, built from the runner's input by the runner when it holds
 * the owner key and by its daemon otherwise; the scope is the writer's own Account and Session.
 */
type SessionModelIntentWrite = NonNullable<SessionOwnerRuntimeFacts['modelIntent']>;
type SessionModelIntentCandidate = ReturnType<typeof createModelIntentMetadataCasCandidate>;

export function createSessionModelIntentCandidate(
  input: SessionModelIntentWrite,
  ownerScope: ModelMutationScope | undefined,
): SessionModelIntentCandidate {
  const nowMs = () => Math.max(Date.now(), input.notBefore);
  const { selection, expected } = input;
  const requiredBefore = 'requiredBefore' in input ? input.requiredBefore : undefined;
  const candidate: SessionModelIntentCandidate = selection === null
    ? {
      update: <TMetadata extends Parameters<SessionModelIntentCandidate['update']>[0]>(metadata: TMetadata): TMetadata => {
        const cleared = clearModelIntentSessionMetadata(metadata);
        const { modelSelectionIntentV2: _previous, ...rest } = cleared;
        return rest as TMetadata;
      },
      readState: () => ({ accepted: true, updatedAt: null }),
    }
    : 'source' in selection
    ? createModelIntentV2MetadataCasCandidate({ selection: { v: 2, updatedAt: 0, ref: selection }, nowMs })
    : createModelIntentMetadataCasCandidate({
      selection,
      nowMs,
      ...(ownerScope ? { ownerScope } : {}),
      ...(requiredBefore ? { captureBefore: true, requiredBefore } : {}),
    });
  if (!expected) return candidate;
  // Each accepted choice has its own later time, so the time alone names the choice this write may
  // replace, whichever of the two saved forms (personal or account-bound) either choice has.
  let current = false;
  return Object.freeze({
    update<TMetadata extends Parameters<SessionModelIntentCandidate['update']>[0]>(metadata: TMetadata): TMetadata {
      current = readModelIntentUpdatedAtFromMetadata(metadata) === expected.updatedAt;
      return current ? candidate.update(metadata) : metadata;
    },
    readState: () => current ? candidate.readState() : { accepted: false, updatedAt: null },
  });
}

/** The runner's permission-mode choice as the fact both writers store; null where the local writer stores nothing. */
export function createPermissionModeIntentFact(permissionMode: string, updatedAt: number): SessionOwnerRuntimeFacts['permissionModeIntent'] | null {
  const intent = parsePermissionIntentAlias(permissionMode);
  return intent ? { permissionMode: intent, updatedAt } : null;
}

/** Save a native approval's permission and matching Mode completion in the same owner update. */
export function applySessionPermissionModeIntent(
  metadata: Metadata,
  fact: NonNullable<SessionOwnerRuntimeFacts['permissionModeIntent']>,
): Metadata {
  const next = fact.permissionMode === undefined ? metadata : applyPermissionModeIntentSessionMetadata(metadata, {
    v: 1, permissionMode: fact.permissionMode, updatedAt: fact.updatedAt,
  });
  if (!fact.completedMode || (fact.permissionMode !== undefined && next === metadata)) return next;
  // An answer that names a permission is the person's newer choice.
  return releaseSessionModeIntent(next, fact.completedMode, fact.updatedAt, fact.permissionMode === undefined);
}

/** Release only the Mode selection the person answered. Run inside the Session owner update. */
export function releaseSessionModeIntent(
  metadata: Metadata,
  expected: Readonly<{ modeId: string; updatedAt: number }>,
  updatedAt: number,
  goesBack = true,
): Metadata {
  const mode = readAcpSessionModeIntentFromMetadata(metadata);
  if (mode?.modeId !== expected.modeId || mode.updatedAt !== expected.updatedAt) return metadata;
  return leaveAcpSessionModeIntentSessionMetadata(metadata, {
    updatedAt: Math.max(updatedAt, readSessionModesMetadata(metadata)?.updatedAt ?? 0), goesBack,
  });
}

/** One merge for a clean exit, run by the runner when it holds the owner key and by its daemon otherwise. */
export function applySessionLifecycleExit(metadata: Metadata, exit: NonNullable<SessionOwnerRuntimeFacts['lifecycleExit']>): Metadata {
  return {
    ...metadata,
    lifecycleState: 'stopped',
    lifecycleStateSince: exit.stoppedAt,
    ...(exit.reason ? { lifecycleStateReason: exit.reason } : {}),
  };
}

/** One retirement merge for a terminal attachment, run by the runner or its daemon. */
export function applySessionTerminalRetirement(
  metadata: Metadata,
  retirement: NonNullable<SessionOwnerRuntimeFacts['terminalRetirement']>,
): Metadata {
  const retired = clearTerminalControlServiceabilityProjection({ metadata, retiredAttachmentId: retirement.attachmentId,
    retiredAt: retirement.retiredAt, terminalMode: retirement.terminalMode });
  return retired === metadata ? metadata : { ...metadata, terminal: SessionTerminalMetadataSchema.parse(retired.terminal) };
}

/** Store the Agent's native Session id under the resume key its Agent declares. */
export function applySessionNativeResumeIdentity(
  metadata: Metadata,
  identity: NonNullable<SessionOwnerRuntimeFacts['nativeResumeIdentity']>,
): Metadata {
  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  const metadataKey = agentId ? getAgentResumeConfig(agentId)?.vendorResumeIdField ?? null : null;
  if (!metadataKey) return metadata;
  return applyProviderSessionIdSessionMetadata(metadata, { metadataKey, value: identity.providerSessionId });
}

type PublishedTurn = Pick<RawSessionRecord, 'latestTurnId' | 'latestTurnStatus' | 'latestTurnStatusObservedAt'>;

export function matchesPublishedTurnForUsageLimitRecoverySupersession(
  fact: NonNullable<SessionOwnerRuntimeFacts['usageLimitRecovery']>,
  publishedTurn: PublishedTurn | undefined,
): publishedTurn is PublishedTurn & { latestTurnStatus: 'in_progress' | 'completed' | 'cancelled' } {
  if (fact.kind !== 'supersede') return false;
  const status = publishedTurn?.latestTurnStatus;
  return publishedTurn?.latestTurnId === fact.turnId
    && (status === 'in_progress' || status === 'completed' || status === 'cancelled')
    && (publishedTurn.latestTurnStatusObservedAt ?? -1) >= fact.observedAt;
}

/** The runner holds no owner key, so the wait it reports is compared with the Session's stored accounts and Home's own turn here. */
function applyUsageLimitRecoveryFact(
  metadata: Metadata,
  fact: NonNullable<SessionOwnerRuntimeFacts['usageLimitRecovery']>,
  publishedTurn: PublishedTurn | undefined,
): Metadata {
  const key = SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY;
  if (fact.kind === 'set') {
    // A connected account's own recovery keeps that account's wait.
    if (!matchesCurrentBinding(metadata, fact.value.selectedAuth)) return metadata;
    return mergeUsageLimitRecoveryFieldIntoMetadata({ latestMetadata: metadata, candidateMetadata: { [key]: fact.value } }) as Metadata;
  }
  if (!matchesPublishedTurnForUsageLimitRecoverySupersession(fact, publishedTurn)) return metadata;
  const wait = readSessionUsageLimitRecoveryFromMetadata(metadata);
  if (!wait || wait.runtimeAuthRecoveryAttemptId || !isPendingUsageLimitRecoveryStatus(wait.status)
    || wait.armedAtMs >= fact.observedAt) return metadata;
  return mergeUsageLimitRecoveryFieldIntoMetadata({ latestMetadata: metadata, baseMetadata: metadata, mode: 'cancel',
    candidateMetadata: { [key]: { ...wait, status: 'cancelled', nextCheckAtMs: null } } }) as Metadata;
}

/** The owner fact for an Agent's published capabilities, or undefined when they don't fit it. */
export function readRuntimeCapabilitiesFact(
  published: unknown,
  capabilitySelection: SessionOwnerRuntimeFacts['capabilitySelection'],
): SessionOwnerRuntimeFacts['agentRuntimeCapabilitiesV1'] {
  let capabilities = published;
  if (capabilities !== null && typeof capabilities === 'object' && 'providerContinuations' in capabilities) {
    // Only the host uses this one. The strict Session facts would refuse the whole snapshot for it.
    const { providerContinuations: _hostOnly, ...sessionCapabilities } = capabilities;
    capabilities = sessionCapabilities;
  }
  const declared = readRecord(readRecord(capabilities).sessionCapabilities);
  if ('stopScope' in declared) {
    // The Agent catalog answers this one, for the same reason.
    const { stopScope: _catalogOnly, ...sessionCapabilities } = declared;
    capabilities = { ...readRecord(capabilities), sessionCapabilities };
  }
  const facts = SessionOwnerRuntimeFactsSchema.shape.agentRuntimeCapabilitiesV1.safeParse(capabilitySelection ? {
    ...(capabilities !== null && typeof capabilities === 'object' && !Array.isArray(capabilities) ? capabilities : {}),
    capabilitySelection,
  } : capabilities ?? null);
  return facts.success ? facts.data : undefined;
}

/** One Role change, applied by the runner to what it follows and by the writer to the owner's record. */
export function applySessionRoleChange(metadata: Metadata, change: NonNullable<SessionOwnerRuntimeFacts['sessionRoles']>): Metadata {
  return 'edit' in change ? applySessionRoleEditToMetadata(metadata, change.edit)
    : writeSessionRoleConfigurationV1ToMetadata(metadata, change.configuration);
}

export function applySessionOwnerRuntimeFacts(
  current: Metadata,
  facts: SessionOwnerRuntimeFacts,
  publishedTurn?: PublishedTurn,
): Metadata {
  let metadata = current;
  if (facts.previousOwnWorkEndedAtMs !== undefined) metadata = applyPreviousOwnWorkEnd(metadata, facts.previousOwnWorkEndedAtMs);
  if (facts.discardedReasoningEffort) metadata = resetDiscardedSessionReasoningEffort(metadata, facts.discardedReasoningEffort);
  if (facts.lifecycleExit) metadata = applySessionLifecycleExit(metadata, facts.lifecycleExit);
  if (facts.nativeResumeIdentity) metadata = applySessionNativeResumeIdentity(metadata, facts.nativeResumeIdentity);
  if (facts.terminalRetirement) metadata = applySessionTerminalRetirement(metadata, facts.terminalRetirement);
  if (facts.permissionModeIntent) metadata = applySessionPermissionModeIntent(metadata, facts.permissionModeIntent);
  if (facts.sessionRoles) metadata = applySessionRoleChange(metadata, facts.sessionRoles);
  const { agentRuntimeCapabilitiesV1, agentRuntimeFacetsV1, ...retained } = metadata;
  const capabilities = facts.agentRuntimeCapabilitiesV1 === undefined
    ? agentRuntimeCapabilitiesV1 : facts.agentRuntimeCapabilitiesV1;
  const facets = facts.agentRuntimeFacetsV1 === undefined
    ? agentRuntimeFacetsV1 : facts.agentRuntimeFacetsV1;
  const nextCapabilities = facts.capabilitySelection
    ? { ...capabilities, capabilitySelection: facts.capabilitySelection } : capabilities;
  const { sessionConfigOptionsV1, ...catalog } = facts.catalog ?? {};
  let next: Metadata = {
    ...retained,
    ...(nextCapabilities ? { agentRuntimeCapabilitiesV1: nextCapabilities } : {}),
    ...(facets ? { agentRuntimeFacetsV1: facets } : {}),
    ...(facts.terminal ? { terminal: facts.terminal } : {}),
    ...catalog,
  };
  if (sessionConfigOptionsV1) next = applySessionControlsMetadata(next, { sessionConfigOptionsState: sessionConfigOptionsV1 });
  if (facts.nativeModes) next = applySessionRuntimeModes(next, facts.nativeModes.agentId, facts.nativeModes);
  if (facts.workState) next = applySessionWorkStateSourcePublication(next, facts.workState);
  if (facts.deferredGoalRefusal) next = refuseDeferredNativeGoal(next, facts.deferredGoalRefusal);
  if (facts.usageLimitRecovery) next = applyUsageLimitRecoveryFact(next, facts.usageLimitRecovery, publishedTurn);
  if (facts.rollbackRanges) next = appendSessionRollbackRanges(next, facts.rollbackRanges.ranges);
  if (facts.activityHeadline || facts.runHelperActivity) {
    next = applySessionActivityHeadlines(next, facts.activityHeadline, facts.runHelperActivity);
  }
  if (facts.capabilitySelectionApply) next = applyCapabilitySelectionApply(next, facts.capabilitySelectionApply);
  return next;
}

export function resetDiscardedSessionReasoningEffort(
  metadata: Metadata,
  intent: NonNullable<SessionOwnerRuntimeFacts['discardedReasoningEffort']>,
): Metadata {
  const configId = PROVIDER_REASONING_EFFORT_OPTION_ID;
  const current = readAcpConfigOptionIntentFromMetadata(metadata, configId);
  if (current?.updatedAt !== intent.updatedAt || current.value !== intent.value) return metadata;
  return applyAcpConfigOptionIntentSessionMetadata(metadata, {
    v: 1, configId, value: null, updatedAt: Math.max(intent.updatedAt + 1, readModelIntentUpdatedAtFromMetadata(metadata)),
  });
}

/**
 * A conversation rollback's metadata write, used by the runner and by its daemon.
 * A range an earlier-or-equal rollback already covers adds nothing, so replaying a
 * recovered range is a no-op and returns the same metadata.
 */
export function appendSessionRollbackRanges(metadata: Metadata, ranges: readonly SessionRollbackRangeV1[]): Metadata {
  const existing = readSessionRollbackRangesV1FromMetadata(metadata);
  const added = ranges.filter((candidate) => !existing?.ranges.some((range) => (
    range.rolledBackAt <= candidate.rolledBackAt
    && range.startSeqInclusive <= candidate.startSeqInclusive
    && range.endSeqInclusive >= candidate.endSeqInclusive
  )));
  if (added.length === 0) return metadata;
  return {
    ...metadata,
    sessionRollbackRangesV1: buildSessionRollbackRangesV1({
      updatedAt: added.reduce((latest, range) => Math.max(latest, range.rolledBackAt), existing?.updatedAt ?? 0),
      ranges: [...(existing?.ranges ?? []), ...added],
    }),
  };
}

/**
 * The one choice for a runner's owner facts: write them itself when it holds the owner key,
 * otherwise send them to its daemon, which seals them with the person's key. A Session another
 * person started here without their sign-in has neither: only that person can open these facts,
 * so they stay in this process (`not_kept`) and the Session goes on without them.
 */
export async function writeSessionOwnerRuntimeFacts(input: Readonly<{
  session: Pick<ApiSessionClient, 'canWriteOwnerMetadata' | 'hasOwnerMetadataAuthority'>;
  facts: SessionOwnerRuntimeFacts;
  writeLocally: () => Promise<void>;
  publishToDaemon?: PublishSessionOwnerRuntimeFacts | undefined;
}>): Promise<'kept' | 'not_kept'> {
  if (!input.session.hasOwnerMetadataAuthority()) return 'not_kept';
  if (!input.publishToDaemon || input.session.canWriteOwnerMetadata()) await input.writeLocally();
  else await input.publishToDaemon(input.facts);
  return 'kept';
}

function headlineEntries(headline: SessionAgentActivityHeadlineV1 | null) {
  return headline ? [...headline.activeEntries, ...(headline.recentEntries ?? [])] : [];
}

function applyRunHelperActivity(
  helpers: SessionAgentActivityHeadlineV1 | null,
  fact: NonNullable<SessionOwnerRuntimeFacts['runHelperActivity']>,
): SessionAgentActivityHeadlineV1 | null {
  const entries = headlineEntries(helpers);
  if (fact.kind === 'observe') {
    const { entry } = fact;
    const previous = entries.find(candidate => candidate.entryId === entry.entryId);
    if (previous && (previous.updatedAt > entry.updatedAt || (
      previous.status === entry.status && previous.title === entry.title
    ))) return helpers;
    return buildSessionAgentActivityHeadline({
      backendId: fact.backendId,
      updatedAt: Math.max(entry.updatedAt, helpers?.updatedAt ?? 0),
      entries: [
        ...entries.filter(candidate => candidate.entryId !== entry.entryId),
        previous?.startedAt === undefined ? entry : { ...entry, startedAt: previous.startedAt },
      ],
      priorOmittedCount: helpers?.truncated?.omittedCount ?? 0,
    });
  }
  if (!helpers?.activeEntries.some(entry => entry.runId === fact.runId)) return helpers;
  return buildSessionAgentActivityHeadline({
    backendId: helpers.backendId,
    updatedAt: Math.max(fact.updatedAt, helpers.updatedAt),
    entries: entries.map(entry => entry.runId === fact.runId && !isTerminalAgentActivityStatus(entry.status)
      ? { ...entry, status: 'cancelled', updatedAt: Math.max(fact.updatedAt, entry.updatedAt) }
      : entry),
    priorOmittedCount: helpers.truncated?.omittedCount ?? 0,
  });
}

/** Merge activity at the owner; the separate workflow key retains its released shape. */
export function applySessionActivityHeadlines(
  metadata: Metadata,
  bundle?: SessionActivityHeadlineBundleV1,
  helperFact?: SessionOwnerRuntimeFacts['runHelperActivity'],
): Metadata {
  const work = readRecord(metadata.work);
  const sources = readRecord(work?.agentActivitySourcesV1);
  const previousHelpers = parseSessionAgentActivityHeadlineV1(sources?.helpers);
  const helpers = helperFact ? applyRunHelperActivity(previousHelpers, helperFact) : previousHelpers;
  if (!bundle && helpers === previousHelpers) return metadata;
  if (!helpers) return {
    ...metadata,
    ...(bundle && {
      sessionWorkflowActivityHeadlineV1: bundle.workflow,
      [SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY]: bundle.agentActivity,
    }),
  };

  const workflow = bundle?.agentActivity ?? (previousHelpers
    ? parseSessionAgentActivityHeadlineV1(sources?.workflow)
    : readSessionAgentActivityHeadlineFromMetadata(metadata));
  // The flat headline is an owner compatibility key outside the narrow Metadata view.
  const next = {
    ...metadata,
    ...(bundle && { sessionWorkflowActivityHeadlineV1: bundle.workflow }),
    work: {
      ...work,
      agentActivitySourcesV1: { helpers, ...(workflow && { workflow }) },
    },
    [SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY]: buildSessionAgentActivityHeadline({
      backendId: workflow?.backendId ?? helpers.backendId,
      ...(workflow?.agentId && { agentId: workflow.agentId }),
      updatedAt: Math.max(workflow?.updatedAt ?? 0, helpers.updatedAt),
      entries: [...headlineEntries(workflow), ...headlineEntries(helpers)],
      priorOmittedCount: (workflow?.truncated?.omittedCount ?? 0) + (helpers.truncated?.omittedCount ?? 0),
    }),
  };
  return next;
}
