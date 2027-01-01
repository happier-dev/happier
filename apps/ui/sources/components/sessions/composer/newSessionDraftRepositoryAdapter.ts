import { SessionRecordRefV1Schema } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { ReviewTaskHandoverBindingV1Schema } from '@happier-dev/protocol/reviews/reviewRoundAddressV1';
import { readAuthoredSessionStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { sameStrictJsonValue, StrictJsonValueSchema, withStrictJsonInput } from '@happier-dev/protocol/json/strictJsonValue';
import { ComposerAttachmentDraftV1Schema, ComposerAttachmentInstanceIdV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { BrowserBridgeTabReferenceV1Schema } from '@happier-dev/protocol/actions/browserBridgeActions';
import { SessionSpaceMembershipTargetV1Schema } from '@happier-dev/protocol/actions';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { nullable, nonoptional, optional, refine, strictObject, string, minLength, union } from 'zod/mini';
import type { StrictJsonValue } from '@happier-dev/protocol/drafts/sessionDrafts';
import type { SessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { isPermissionMode } from '@/sync/domains/permissions/permissionTypes';
import {
    projectPredecessorSessionDraftAuthoringFields,
    projectNewSessionDraftSyncedAuthoringFields,
    readSyncedSessionAuthoringFields,
} from '@/sync/domains/input/drafts/sessionAuthoringDraftProjection';
import { resolveNewSessionCompatAgentType } from '@/components/sessions/new/modules/resolveNewSessionCompatAgentType';
import { resolveDraftBackendTarget } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type {
    NewSessionComposerAttachmentSeedV1,
    NewSessionDraft,
} from '@/sync/domains/state/persistence';
import {
    flushSessionDraft,
    captureSessionDraftCurrentness,
    clearSessionDraftCurrentnessLocal,
    getSessionDraftSnapshot,
    getSessionComposerDraftSnapshot,
    isNewSessionDraftListed,
    NEW_SESSION_ATTACHMENT_SEEDS_DRAFT_PATH,
    NEW_SESSION_BOT_TEMPLATE_DRAFT_PATH,
    writeNewSessionDraft,
    writeSessionDraftLocalSupplement,
    type SessionDraftConflict,
    type SessionDraftMaterializationIntent,
    type SessionDraftSnapshot,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { PluginUiSessionPlacementProjectQueryV1Schema } from '@happier-dev/protocol/plugins/ui';
import { buildNewSessionDraftLocalState } from '@/sync/ops/sessionDrafts/newSessionDraftLocalState';
import { readSyncedSessionAutomationDraft } from '@/sync/domains/automations/automationDraft';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { PluginUiNewSessionActionDefaultV1Schema, PluginUiNewSessionCreationReviewV1Schema, PluginUiNewSessionSeedAttachmentV1Schema, PluginUiNewSessionSeedV1Schema, StoredPluginUiNewSessionSeedOriginV1Schema } from '@happier-dev/protocol/plugins/ui';
import { readSessionInstructionsAuthoringDraft } from '@/sync/domains/state/sessionInstructionsDraft';
import { ManagedMachineAcquisitionDraftReadSchema, ManagedMachineSelectionDraftReadSchema } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { WorkSuggestionDraftSourceSchema } from '@/sync/ops/sessionDrafts/workSuggestionDraftSource';
import { BotTemplateReleaseSourceV2Schema } from '@happier-dev/protocol/bots/templates/botTemplateAddressV1';
import { BotTemplateSetupSelectionsV1Schema } from '@happier-dev/protocol/bots/templates/templateSetupSelectionsV1';
import { ArtifactRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { getSessionDraftAuthoringFieldValues, getSessionDraftDocumentField } from '@/sync/ops/sessionDrafts/sessionDraftDocumentFields';

import { PluginIdSchema } from '@happier-dev/protocol/plugins/manifest';
import { isCurrentUiContextAttachment } from '@/components/sessions/new/attachments/currentUiContextAttachmentSeed';

const storedAttachmentSeedSchema = createStoredReadSchema(strictObject({
    ...PluginUiNewSessionSeedAttachmentV1Schema.shape,
    instanceId: ComposerAttachmentInstanceIdV1Schema,
    pluginId: string().check(refine(value => PluginIdSchema.safeParse(value).success)),
}));

function isOpenerPageSeed(seed: NewSessionComposerAttachmentSeedV1): boolean {
    return isCurrentUiContextAttachment({ pluginId: seed.pluginId, localId: seed.attachmentLocalId });
}

function readSyncedAttachmentSeedValues(document: SessionDraftSnapshot['document'] | null): readonly StrictJsonValue[] {
    const value = getSessionDraftDocumentField(document, NEW_SESSION_ATTACHMENT_SEEDS_DRAFT_PATH)?.value;
    return Array.isArray(value) ? value : [];
}

export function readNewSessionDraftAttachmentSeeds(
    snapshot: Pick<SessionDraftSnapshot, 'document' | 'localSupplement'>,
): readonly NewSessionComposerAttachmentSeedV1[] {
    const retained = snapshot.localSupplement.newSessionLocalState?.composerAttachmentSeeds;
    const local = Array.isArray(retained) ? retained : [];
    const synced = readSyncedAttachmentSeedValues(snapshot.document).flatMap(value => {
        const parsed = storedAttachmentSeedSchema.safeParse(value);
        return parsed.success && !isOpenerPageSeed(parsed.data) ? [parsed.data] : [];
    });
    if (synced.length === 0) return local;
    const syncedIds = new Set(synced.map(seed => seed.instanceId));
    return [...synced, ...local.filter(seed => !syncedIds.has(seed.instanceId))];
}

const storedBotTemplateSchema = createStoredReadSchema(strictObject({
    source: BotTemplateReleaseSourceV2Schema,
    version: string().check(minLength(1)),
    revision: optional(ArtifactRevisionV1Schema),
    instructions: optional(string()),
    setup: optional(BotTemplateSetupSelectionsV1Schema),
}));

const botTemplateProjectionByValue = new WeakMap<object, NonNullable<NewSessionDraft['botTemplate']> | undefined>();
function readStoredBotTemplate(value: unknown): NewSessionDraft['botTemplate'] {
    if (!value || typeof value !== 'object') return undefined;
    if (botTemplateProjectionByValue.has(value)) return botTemplateProjectionByValue.get(value);
    const parsed = storedBotTemplateSchema.safeParse(value);
    const result = parsed.success ? parsed.data : undefined;
    botTemplateProjectionByValue.set(value, result);
    return result;
}

const storedAuthoringScope = strictObject({
    serverId: string().check(minLength(1)),
    accountId: string().check(minLength(1)),
});
const storedPostCreateActionSchema = union([
    strictObject({
        intent: nonoptional(PluginUiNewSessionSeedV1Schema.shape.postCreateAction),
        pluginId: string().check(minLength(1)),
        contributionLocalId: optional(string().check(minLength(1))),
        authoringScope: storedAuthoringScope,
    }),
    strictObject({
        browserTab: BrowserBridgeTabReferenceV1Schema,
        attachmentInstanceId: string().check(minLength(1)),
        authoringScope: storedAuthoringScope,
    }),
]);
const postCreateActionWriteSchema = withStrictJsonInput(storedPostCreateActionSchema);

function strictJson(value: unknown): StrictJsonValue {
    return StrictJsonValueSchema.parse(value);
}

export type NewSessionDraftRepositoryProjection = Readonly<{
    draft: Readonly<NewSessionDraft>;
    /** Canonical repository document revision, never a wall-clock surrogate. */
    revision: number;
    /**
     * Live repository conflict for explicit Use-synced/Keep-device resolution.
     * The New Session access owner consumes only the access/context field
     * presence below; it never invents a second conflict store.
     */
    conflict: SessionDraftConflict | null;
}>;

// The repository replaces snapshots when document, local custody, conflict or
// status changes. Reuse this boundary's validated projection across readers;
// a list publication must not re-parse every unchanged retained draft.
const draftProjectionSnapshots = new WeakMap<NonNullable<ReturnType<typeof getSessionComposerDraftSnapshot>>, NewSessionDraftRepositoryProjection>();

/** Repository field id for the synchronized initial-access authoring value. */
export const NEW_SESSION_DRAFT_ACCESS_CONFLICT_FIELD_ID = 'target.authoring.access';
/** Repository field id for the synchronized Team-context authoring value. */
export const NEW_SESSION_DRAFT_PRIMARY_TEAM_CONFLICT_FIELD_ID = 'target.authoring.primaryTeamId';

export function hasNewSessionDraftAccessConflict(conflict: SessionDraftConflict | null | undefined): boolean {
    return conflict?.fields.some((field) => field.fieldId === NEW_SESSION_DRAFT_ACCESS_CONFLICT_FIELD_ID) === true;
}

export function hasNewSessionDraftPrimaryTeamConflict(conflict: SessionDraftConflict | null | undefined): boolean {
    return conflict?.fields.some((field) => field.fieldId === NEW_SESSION_DRAFT_PRIMARY_TEAM_CONFLICT_FIELD_ID) === true;
};

export function readNewSessionDraftProjectionFromRepository(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    listedOnly?: boolean;
}>): NewSessionDraftRepositoryProjection | null {
    const address = { kind: 'newSession' as const, draftId: input.draftId };
    const snapshot = getSessionComposerDraftSnapshot(input.scope, address);
    if (!snapshot || snapshot.targetKind !== 'newSession') return null;
    const retained = input.listedOnly ? getSessionDraftSnapshot(input.scope, address) : null;
    if (input.listedOnly && (!retained?.materialized || !isNewSessionDraftListed({ ...retained, readView: snapshot }))) return null;
    const cached = draftProjectionSnapshots.get(snapshot);
    if (cached) return cached;
    const draftSnapshot = retained ?? getSessionDraftSnapshot(input.scope, address);
    const document = draftSnapshot?.document ?? null;
    const attachmentSeeds = draftSnapshot ? readNewSessionDraftAttachmentSeeds(draftSnapshot) : [];
    const botTemplateField = getSessionDraftDocumentField(document, NEW_SESSION_BOT_TEMPLATE_DRAFT_PATH);
    const fields = getSessionDraftAuthoringFieldValues(document);
    const authoring = readSyncedSessionAuthoringFields(fields);
    const startSettings = readAuthoredSessionStartSettingsV1(authoring.startSettings);
    const predecessorAuthoring = projectPredecessorSessionDraftAuthoringFields(fields, snapshot.updatedAt);
    const attachments = Array.isArray(snapshot.composer.attachments.value)
        ? snapshot.composer.attachments.value.flatMap((value) => {
            const parsed = createStoredReadSchema(ComposerAttachmentDraftV1Schema).safeParse(value);
            return parsed.success ? [parsed.data] : [];
        })
        : [];
    const hasCanonicalExecutionTarget = Object.prototype.hasOwnProperty.call(authoring, 'executionTarget');
    const hasCanonicalAgentTarget = Object.prototype.hasOwnProperty.call(authoring, 'agentTarget');
    const canonicalExecutionTarget = hasCanonicalExecutionTarget
        ? authoring.executionTarget
        : predecessorAuthoring.executionTarget;
    const executionTarget = canonicalExecutionTarget ?? null;
    const agentTarget = hasCanonicalAgentTarget
        ? authoring.agentTarget ?? null
        : predecessorAuthoring.agentTarget ?? null;
    const modelSelection = Object.prototype.hasOwnProperty.call(authoring, 'modelSelection')
        ? authoring.modelSelection
        : hasCanonicalAgentTarget
            ? undefined
            : predecessorAuthoring.modelSelection;
    const backendTarget = resolveDraftBackendTarget({ agentTarget }) ?? undefined;
    const localState = snapshot.localSupplement.newSessionLocalState;
    const placementProjectQuery = PluginUiSessionPlacementProjectQueryV1Schema.safeParse(localState?.placementProjectQuery);
    // Retained 0.3 Bot drafts wrote these sole-copy values locally. A canonical
    // field, including an explicit clear or invalid value, always supersedes it.
    // The next authoring write migrates them and removes the local copies.
    const retainedAuthoring = readSyncedSessionAuthoringFields(localState);
    const sessionName = Object.prototype.hasOwnProperty.call(fields, 'sessionName') ? authoring.sessionName : retainedAuthoring.sessionName;
    const initialSessionFacts = Object.prototype.hasOwnProperty.call(fields, 'initialSessionFacts') ? authoring.initialSessionFacts : retainedAuthoring.initialSessionFacts;
    const memoryEnabled = Object.prototype.hasOwnProperty.call(fields, 'memoryEnabled') ? authoring.memoryEnabled : retainedAuthoring.memoryEnabled;
    const promptStack = Object.prototype.hasOwnProperty.call(fields, 'promptStack') ? authoring.promptStack : retainedAuthoring.promptStack;
    const instructionsDraft = readSessionInstructionsAuthoringDraft(localState?.instructionsDraft);
    const reviewHandover = ReviewTaskHandoverBindingV1Schema.safeParse(localState?.reviewHandover);
    const recordAssociation = SessionRecordRefV1Schema.safeParse(localState?.recordAssociation);
    const authoringOrigin = StoredPluginUiNewSessionSeedOriginV1Schema.safeParse(localState?.authoringOrigin);
    const workSuggestion = localState?.workSuggestion === undefined
        ? undefined : WorkSuggestionDraftSourceSchema.safeParse(localState.workSuggestion);
    const postCreateAction = localState?.postCreateAction === undefined
        ? undefined : storedPostCreateActionSchema.safeParse(localState.postCreateAction);
    const actionDefault = createStoredReadSchema(PluginUiNewSessionActionDefaultV1Schema).safeParse(localState?.actionDefault);
    const creationReview = PluginUiNewSessionCreationReviewV1Schema.safeParse(localState?.creationReview);
    const spaceMembership = nullable(SessionSpaceMembershipTargetV1Schema).safeParse(localState?.spaceMembership);
    const managedMachineSelection = nullable(ManagedMachineSelectionDraftReadSchema).safeParse(localState?.managedMachineSelection);
    const managedMachineAcquisition = nullable(ManagedMachineAcquisitionDraftReadSchema).safeParse(localState?.managedMachineAcquisition);
    const hasManagedTarget = (managedMachineSelection.success && managedMachineSelection.data !== null)
        || (managedMachineAcquisition.success && managedMachineAcquisition.data !== null);
    const managedTargetServerId = hasManagedTarget
        && typeof localState?.targetServerId === 'string'
        ? localState.targetServerId
        : null;
    const automationDraft = authoring.automation
        ? readSyncedSessionAutomationDraft(authoring.automation, localState?.entryIntent === 'composer', localState?.pendingAutomationId)
        : undefined;
    const botTemplate = readStoredBotTemplate(botTemplateField ? botTemplateField.value : localState?.botTemplate);
    const draft: NewSessionDraft = {
        ...(localState?.intro === undefined ? {} : { intro: localState.intro }),
        ...(botTemplate ? { botTemplate } : {}),
        ...(localState?.openedSetup === undefined ? {} : { openedSetup: localState.openedSetup }),
        ...(typeof sessionName === 'string' ? { sessionName } : {}),
        ...(initialSessionFacts ? { initialSessionFacts } : {}),
        ...(authoring.continuedSession ? { continuedSession: authoring.continuedSession } : {}),
        ...(typeof memoryEnabled === 'boolean' ? { memoryEnabled } : {}),
        ...(startSettings ? { startSettings } : {}),
        ...(localState?.isolationOverride === 'directly' ? { isolationOverride: localState.isolationOverride } : {}),
        ...(authoring.sessionPlacement === undefined ? {} : { sessionPlacement: authoring.sessionPlacement }),
        ...(promptStack ? { promptStack } : {}),
        ...(instructionsDraft === undefined ? {} : { instructionsDraft }),
        input: typeof snapshot.composer.text.value === 'string'
            ? snapshot.composer.text.value
            : '',
        ...(reviewHandover.success ? { reviewHandover: reviewHandover.data } : {}),
        ...(recordAssociation.success ? { recordAssociation: recordAssociation.data } : {}),
        ...(authoringOrigin.success ? { authoringOrigin: authoringOrigin.data } : {}),
        ...(actionDefault.success ? { actionDefault: actionDefault.data } : {}),
        ...(creationReview.success ? { creationReview: creationReview.data } : {}),
        ...(localState?.taskComposer === true ? { taskComposer: true } : {}),
        ...(postCreateAction?.success ? { postCreateAction: postCreateAction.data } : {}),
        ...(workSuggestion?.success ? { workSuggestion: workSuggestion.data } : {}),
        ...(spaceMembership.success ? { spaceMembership: spaceMembership.data } : {}),
        ...(attachments.length > 0 ? { composerAttachments: attachments } : {}),
        ...(attachmentSeeds.length > 0 ? { composerAttachmentSeeds: attachmentSeeds } : {}),
        ...(snapshot.localSupplement.launchUserAttemptId
            ? { launchUserAttemptId: snapshot.localSupplement.launchUserAttemptId }
            : {}),
        selectedMachineId: executionTarget?.kind === 'machine' ? executionTarget.target.machineId : null,
        selectedPath: authoring.directory ?? null,
        ...(authoring.directoryKind && authoring.directoryKind !== 'path' ? { directoryKind: authoring.directoryKind } : {}),
        targetServerId: executionTarget?.kind === 'machine' ? executionTarget.target.serverId : executionTarget?.serverId ?? managedTargetServerId,
        executionTarget,
        ...(localState?.placementExplicit === true ? { placementExplicit: true } : {}),
        ...(localState?.permissionModeExplicit === true ? { permissionModeExplicit: true } : {}),
        ...(managedMachineSelection.success ? { managedMachineSelection: managedMachineSelection.data } : {}),
        ...(managedMachineAcquisition.success ? { managedMachineAcquisition: managedMachineAcquisition.data } : {}),
        ...(authoring.temporaryComputerActivationRef !== undefined
            ? { temporaryComputerActivationRef: authoring.temporaryComputerActivationRef }
            : {}),
        ...(Array.isArray(localState?.placementCandidates) && localState.placementCandidates.length > 0
            ? { placementCandidates: localState.placementCandidates }
            : {}),
        ...(placementProjectQuery.success ? { placementProjectQuery: placementProjectQuery.data } : {}),
        agentTarget,
        agentType: resolveNewSessionCompatAgentType({
            backendTarget,
            persistedAgentId: null,
            selectedBuiltInAgentId: 'codex',
        }),
        ...(backendTarget !== undefined
            ? { backendTarget }
            : {}),
        ...(authoring.access !== undefined ? { access: authoring.access } : {}),
        ...(authoring.initialTriggers !== undefined ? { initialTriggers: authoring.initialTriggers } : {}),
        ...(authoring.primaryTeamId !== undefined ? { primaryTeamId: authoring.primaryTeamId } : {}),
        ...(authoring.projectContext !== undefined ? { projectContext: authoring.projectContext } : {}),
        ...(authoring.organizationPlacement !== undefined
            ? { organizationPlacement: authoring.organizationPlacement }
            : {}),
        ...(localState?.teamCredentialBindings !== undefined
            ? { teamCredentialBindings: localState.teamCredentialBindings }
            : {}),
        ...(authoring.checkoutCreationDraft !== undefined ? { checkoutCreationDraft: authoring.checkoutCreationDraft } : {}),
        ...(localState?.windowsRemoteSessionLaunchModeOverride
            ? { windowsRemoteSessionLaunchModeOverride: localState.windowsRemoteSessionLaunchModeOverride }
            : {}),
        entryIntent: localState?.entryIntent ?? 'session',
        selectedProfileId: authoring.profileId ?? null,
        ...(authoring.startAs?.kind === 'role' ? { authoredAgentChoice: authoring.startAs } : {}),
        ...(authoring.startAs?.kind === 'crew' ? {
            authoredAgentChoice: { kind: 'crew' as const, crewId: authoring.startAs.crewId },
            ...(authoring.startAs.keepRunningAsBot ? { keepRunningAsBot: true as const } : {}),
        } : {}),
        ...(authoring.approvalProfileId === undefined ? {} : { approvalProfileId: authoring.approvalProfileId }),
        ...(authoring.multiProviderPoolId === undefined ? {} : { multiProviderPoolId: authoring.multiProviderPoolId }),
        selectedSecretId: localState?.selectedSecretId ?? null,
        selectedSecretIdByProfileIdByEnvVarName: localState?.selectedSecretIdByProfileIdByEnvVarName ?? null,
        sessionOnlySecretValueEncByProfileIdByEnvVarName:
            localState?.sessionOnlySecretValueEncByProfileIdByEnvVarName ?? null,
        ...(authoring.transcriptStorage === 'direct' || authoring.transcriptStorage === 'persisted'
            ? { transcriptStorage: authoring.transcriptStorage }
            : {}),
        permissionMode: isPermissionMode(authoring.permissionMode) ? authoring.permissionMode : 'default',
        ...(modelSelection !== undefined ? { modelSelection } : {}),
        ...(authoring.capabilitySelection !== undefined ? { capabilitySelection: authoring.capabilitySelection } : {}),
        ...(authoring.runtimeDescriptorV1 !== undefined
            ? { runtimeDescriptorV1: authoring.runtimeDescriptorV1 }
            : {}),
        acpSessionModeId: authoring.acpSessionModeId ?? null,
        sessionConfigOptionOverrides: localState?.sessionConfigOptionOverrides ?? null,
        backendNewSessionOptionStateByTargetKey: localState?.backendNewSessionOptionStateByTargetKey ?? null,
        ...(authoring.resumeSessionId ? { resumeSessionId: authoring.resumeSessionId } : {}),
        ...(automationDraft ? { automationDraft } : {}),
        updatedAt: snapshot.updatedAt,
    };
    const projection = { draft, revision: snapshot.revision, conflict: snapshot.conflict };
    draftProjectionSnapshots.set(snapshot, projection);
    return projection;
}

export function readNewSessionDraftFromRepository(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
}>): Readonly<NewSessionDraft> | null {
    return readNewSessionDraftProjectionFromRepository(input)?.draft ?? null;
}

function projectNewSessionDraftAuthoring(draft: NewSessionDraft, scopeServerId: string) {
    return projectNewSessionDraftSyncedAuthoringFields({ draft, scopeServerId });
}

export function bindNewSessionDraftRecord(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    record: NonNullable<NewSessionDraft['recordAssociation']>;
}>): void {
    const address = { kind: 'newSession', draftId: input.draftId } as const;
    const snapshot = getSessionDraftSnapshot(input.scope, address);
    if (!snapshot) return;
    let localState = snapshot.localSupplement.newSessionLocalState;
    if (!localState) {
        const draft = readNewSessionDraftFromRepository(input);
        if (!draft) return;
        localState = buildNewSessionDraftLocalState(draft);
    }
    if (sameStrictJsonValue(localState.recordAssociation, input.record)) return;
    writeSessionDraftLocalSupplement({ scope: input.scope, address, patch: {
        newSessionLocalState: { ...localState, recordAssociation: SessionRecordRefV1Schema.parse(input.record) },
    } });
}

/** Consume a draft's local intent before dispatch so later completion cannot replay it. */
export function replaceNewSessionDraftPostCreateAction(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    previous: NonNullable<NewSessionDraft['postCreateAction']>;
    next: NonNullable<NewSessionDraft['postCreateAction']>;
}>): void {
    const address = { kind: 'newSession', draftId: input.draftId } as const;
    const localState = getSessionDraftSnapshot(input.scope, address)?.localSupplement.newSessionLocalState;
    if (localState && sameStrictJsonValue(localState.postCreateAction, input.previous)) {
        writeSessionDraftLocalSupplement({ scope: input.scope, address, patch: {
            newSessionLocalState: { ...localState, postCreateAction: postCreateActionWriteSchema.parse(input.next) },
        } });
    }
}

export function takeNewSessionDraftPostCreateAction(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
}>): NewSessionDraft['postCreateAction'] {
    const address = { kind: 'newSession', draftId: input.draftId } as const;
    const localState = getSessionDraftSnapshot(input.scope, address)?.localSupplement.newSessionLocalState;
    if (localState?.postCreateAction === undefined) return undefined;
    const { postCreateAction, ...remaining } = localState;
    const parsed = storedPostCreateActionSchema.safeParse(postCreateAction);
    const action = parsed.success ? parsed.data : undefined;
    const attachments = action && 'browserTab' in action
        ? getSessionComposerDraftSnapshot(input.scope, address)?.composer.attachments.value : undefined;
    writeSessionDraftLocalSupplement({ scope: input.scope, address, patch: { newSessionLocalState: remaining } });
    if (action && 'browserTab' in action && (!Array.isArray(attachments) || !attachments.some(record =>
        record && typeof record === 'object' && 'instanceId' in record && record.instanceId === action.attachmentInstanceId))) {
        return undefined;
    }
    return action;
}

/** An explicit inherit edit removes the authored reference through the repository's existing clear owner. */
function clearExplicitlyUnsetPreferences(input: Readonly<{ scope: ServerAccountScope; draftId: string; draft: NewSessionDraft }>) {
    const fieldIds = (['approvalProfileId', 'multiProviderPoolId', 'checkoutCreationDraft'] as const)
        .filter(field => Object.prototype.hasOwnProperty.call(input.draft, field) && input.draft[field] === undefined)
        .map(field => `target.authoring.${field}`);
    if (fieldIds.length === 0) return;
    const address = { kind: 'newSession' as const, draftId: input.draftId };
    const currentness = captureSessionDraftCurrentness({ scope: input.scope, address, fieldIds });
    clearSessionDraftCurrentnessLocal({ scope: input.scope, address, currentness, fieldIds });
}

export function writeNewSessionDraftToRepository(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    draft: NewSessionDraft;
    materializationIntent?: SessionDraftMaterializationIntent;
}>): void {
    const draft = input.draft;
    const seeds = draft.composerAttachmentSeeds ?? [];
    const syncedSeeds = seeds.filter(seed => !isOpenerPageSeed(seed));
    const pageSeeds = seeds.filter(isOpenerPageSeed);
    clearExplicitlyUnsetPreferences(input);
    writeNewSessionDraft({
        scope: input.scope,
        draftId: input.draftId,
        patch: {
            ...(draft.botTemplate === undefined ? {} : { botTemplate: strictJson(draft.botTemplate) }),
            text: draft.input,
            attachments: (draft.composerAttachments ?? []).map(strictJson),
            attachmentSeeds: syncedSeeds.map(strictJson),
            authoring: projectNewSessionDraftAuthoring(draft, input.scope.serverId),
        },
        ...(draft.reviewHandover ? { deviceLocal: true } : {}),
        materializationIntent: input.materializationIntent ?? 'userEdit',
    });
    writeSessionDraftLocalSupplement({
        scope: input.scope,
        address: { kind: 'newSession', draftId: input.draftId },
        patch: { newSessionLocalState: buildNewSessionDraftLocalState({
            ...draft,
            composerAttachmentSeeds: pageSeeds.length > 0 ? pageSeeds : undefined,
        }) },
        materializationIntent: input.materializationIntent,
    });
    fireAndForget(
        flushSessionDraft({ scope: input.scope, address: { kind: 'newSession', draftId: input.draftId } }),
        { tag: 'newSessionDraftRepository.flush' },
    );
}

/**
 * New Session authoring writes own authoring/routing fields only. Live composer text,
 * mentions, and attachments commit immediately through the repository Composer owner;
 * including them here would let a stale debounced snapshot overwrite newer input.
 * Delayed callers also preserve the immediately committed title; explicit authored
 * writes retain their supplied title.
 */
export function writeNewSessionAuthoringDraftToRepository(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    draft: NewSessionDraft;
    /** A delayed render snapshot must not replace an immediately committed title edit. */
    preserveLiveSessionName?: boolean;
    /** Autosave keeps only authored content; `seeded` also keeps a setup the person handed on. */
    materializationIntent?: SessionDraftMaterializationIntent;
}>): void {
    const live = readNewSessionDraftFromRepository(input);
    const retained = getSessionDraftSnapshot(input.scope, { kind: 'newSession', draftId: input.draftId });
    // Unreadable retained custody is not a missing draft for resolved-default autosave.
    if (!live && retained) return;
    const draft = {
        ...input.draft,
        // Screen autosave owns editable authoring fields, while the opener's intro and setup stay with their draft.
        ...(input.draft.intro === undefined && live?.intro !== undefined ? { intro: live.intro } : {}),
        ...(live?.openedSetup === undefined ? {} : { openedSetup: live.openedSetup }),
        // Keep only requests already held locally. Composer alone edits synchronized requests.
        composerAttachmentSeeds: retained?.localSupplement.newSessionLocalState?.composerAttachmentSeeds,
        // Action name and launch edits are committed by their leaf control.
        actionDefault: live?.actionDefault ?? input.draft.actionDefault,
        creationReview: live?.creationReview,
        taskComposer: live?.taskComposer,
        // What a Send took out of the continued Session is written by it alone; an absent field is no write.
        continuedSession: undefined,
        // The post-create checkpoint consumes this seed field. Autosave cannot restore it.
        postCreateAction: live?.postCreateAction,
        workSuggestion: live?.workSuggestion,
        reviewHandover: live?.reviewHandover,
        recordAssociation: live?.recordAssociation,
        // Removing the automation clears the saved one; a draft that never had one writes no automation field.
        automationDraft: input.draft.automationDraft?.enabled || live?.automationDraft ? input.draft.automationDraft : null,
        ...(input.preserveLiveSessionName && live ? {
            sessionName: live.sessionName,
            instructionsDraft: live.instructionsDraft,
            promptStack: live.promptStack,
        } : {}),
    };
    clearExplicitlyUnsetPreferences({ ...input, draft });
    writeNewSessionDraft({
        scope: input.scope,
        draftId: input.draftId,
        patch: {
            authoring: projectNewSessionDraftAuthoring(draft, input.scope.serverId),
            ...(!getSessionDraftDocumentField(
                retained?.document ?? null,
                NEW_SESSION_BOT_TEMPLATE_DRAFT_PATH,
            ) && (live?.botTemplate ?? (!live ? draft.botTemplate : undefined))
                ? { botTemplate: strictJson(live?.botTemplate ?? draft.botTemplate) } : {}),
        },
        materializationIntent: input.materializationIntent ?? 'userEdit',
    });
    writeSessionDraftLocalSupplement({
        scope: input.scope,
        address: { kind: 'newSession', draftId: input.draftId },
        patch: { newSessionLocalState: buildNewSessionDraftLocalState(draft) },
        materializationIntent: input.materializationIntent,
    });
    fireAndForget(
        flushSessionDraft({ scope: input.scope, address: { kind: 'newSession', draftId: input.draftId } }),
        { tag: 'newSessionDraftRepository.flush' },
    );
}

/** Select the saved Preset in the existing composer draft. */
export function writeNewSessionPresetToRepository(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    profileId: string;
}>): boolean {
    const address = { kind: 'newSession' as const, draftId: input.draftId };
    if (!getSessionDraftSnapshot(input.scope, address)) return false;
    writeNewSessionDraft({ scope: input.scope, draftId: input.draftId,
        patch: { authoring: { profileId: input.profileId, startAs: null } }, materializationIntent: 'userEdit' });
    fireAndForget(flushSessionDraft({ scope: input.scope, address }), { tag: 'newSessionDraftRepository.flush' });
    return true;
}

/** Title edits use the current authoring snapshot without rewriting Composer input. */
export function writeNewSessionNameToRepository(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    sessionName: string;
}>): void {
    const draft = readNewSessionDraftFromRepository(input);
    if (!draft) return;
    writeNewSessionAuthoringDraftToRepository({ ...input, draft: { ...draft, sessionName: input.sessionName } });
}

/**
 * A New Bot draft's face choice rides in its creation identity, so Session birth carries it in the same metadata.
 * `null` removes the choice (the draft's own seed and the Account's default style draw it again).
 */
export function writeNewSessionBotFaceToRepository(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    botFace: SessionBotFaceV1 | null;
}>): void {
    const draft = readNewSessionDraftFromRepository(input);
    if (!draft?.initialSessionFacts) return;
    const { botFace: _previous, ...facts } = draft.initialSessionFacts;
    writeNewSessionAuthoringDraftToRepository({ ...input, draft: { ...draft,
        initialSessionFacts: input.botFace ? { ...facts, botFace: input.botFace } : facts } });
}

/** The person's choice to leave the weekly memory upkeep out of this Bot, kept with the draft until it is made. */
export function writeNewSessionBotUpkeepSkipToRepository(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    skipped: boolean;
}>): void {
    const draft = readNewSessionDraftFromRepository(input);
    if (!draft?.initialSessionFacts) return;
    const { skipMemoryUpkeep: _previous, ...facts } = draft.initialSessionFacts;
    writeNewSessionAuthoringDraftToRepository({ ...input, draft: { ...draft,
        initialSessionFacts: input.skipped ? { ...facts, skipMemoryUpkeep: true } : facts } });
}

export function writeNewSessionBotTemplateToRepository(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    botTemplate: NonNullable<NewSessionDraft['botTemplate']>;
}>): void {
    const address = { kind: 'newSession' as const, draftId: input.draftId };
    if (!readNewSessionDraftFromRepository(input)?.botTemplate) return;
    writeNewSessionDraft({ scope: input.scope, draftId: input.draftId,
        patch: { botTemplate: strictJson(input.botTemplate) }, materializationIntent: 'userEdit' });
    fireAndForget(flushSessionDraft({ scope: input.scope, address }), { tag: 'newSessionDraftRepository.flushBotTemplate' });
}

/** Lazy authoring shares the existing local draft; no Artifact write happens here. */
export function writeNewSessionInstructionsToRepository(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    instructionsDraft: NewSessionDraft['instructionsDraft'];
    promptStack?: NewSessionDraft['promptStack'];
    materializationIntent?: 'seededContext';
}>): void {
    const address = { kind: 'newSession' as const, draftId: input.draftId };
    if (!getSessionDraftSnapshot(input.scope, address)) {
        if (input.materializationIntent === 'seededContext') return;
        // Explicit Instructions authoring materializes the ordinary draft;
        // passive configuration autosaves retain their existing userEdit rule.
        writeNewSessionDraft({ scope: input.scope, draftId: input.draftId,
            patch: {}, materializationIntent: 'seeded' });
    }
    const draft = readNewSessionDraftFromRepository(input);
    if (!draft) return;
    writeNewSessionAuthoringDraftToRepository({ ...input, draft: { ...draft,
            instructionsDraft: input.instructionsDraft,
            ...(input.promptStack !== undefined ? { promptStack: input.promptStack } : {}),
        } });
}

/**
 * Narrow Temporary-computer activation-reference writer. It patches only the
 * synchronized `temporaryComputerActivationRef` field so an explicit set/clear
 * never overwrites concurrent authoring (prompt, target, agent, access, ...).
 * `null` is the explicit synchronized clear for this nullable field; the
 * repository treats an absent key as "no write". Flush is fire-and-forget
 * like the other New Session writers; offline failure keeps the local waiting
 * item visible through the repository status owner.
 */
export function writeTemporaryComputerActivationRefToRepository(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    activationRef: NonNullable<NewSessionDraft['temporaryComputerActivationRef']> | null;
}>): void {
    writeNewSessionDraft({
        scope: input.scope,
        draftId: input.draftId,
        patch: { authoring: { temporaryComputerActivationRef: input.activationRef } },
        materializationIntent: 'userEdit',
    });
    fireAndForget(
        flushSessionDraft({ scope: input.scope, address: { kind: 'newSession', draftId: input.draftId } }),
        { tag: 'newSessionDraftRepository.flush' },
    );
}

/** Writes only where the draft comes from, so a concurrent edit of anything else stays. */
export function writeNewSessionContinuedSessionToRepository(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    continuedSession: NonNullable<NewSessionDraft['continuedSession']>;
}>): void {
    writeNewSessionDraft({ scope: input.scope, draftId: input.draftId,
        patch: { authoring: { continuedSession: input.continuedSession } }, materializationIntent: 'userEdit' });
    fireAndForget(flushSessionDraft({ scope: input.scope, address: { kind: 'newSession', draftId: input.draftId } }),
        { tag: 'newSessionDraftRepository.flush' });
}

/** Clear only the host-created pending Composer requests that were admitted. */
export function clearNewSessionComposerAttachmentSeedsFromRepository(input: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    seeds: readonly NewSessionComposerAttachmentSeedV1[];
}>): void {
    if (input.seeds.length === 0) return;
    const address = { kind: 'newSession' as const, draftId: input.draftId };
    const snapshot = getSessionDraftSnapshot(input.scope, address);
    if (!snapshot) return;
    const retiredIds = new Set(input.seeds.map(seed => seed.instanceId));
    const localState = snapshot.localSupplement.newSessionLocalState;
    if (localState?.composerAttachmentSeeds) {
        const { composerAttachmentSeeds: local, ...rest } = localState;
        const remaining = local.filter(seed => !retiredIds.has(seed.instanceId));
        if (remaining.length !== local.length) {
            writeSessionDraftLocalSupplement({
                scope: input.scope,
                address,
                patch: { newSessionLocalState: remaining.length ? { ...rest, composerAttachmentSeeds: remaining } : rest },
            });
        }
    }
    const synced = readSyncedAttachmentSeedValues(snapshot.document);
    const remaining = synced.filter(value => !value || typeof value !== 'object'
        || !('instanceId' in value) || typeof value.instanceId !== 'string' || !retiredIds.has(value.instanceId));
    if (remaining.length === synced.length) return;
    writeNewSessionDraft({
        scope: input.scope,
        draftId: input.draftId,
        patch: { attachmentSeeds: remaining },
        materializationIntent: 'passiveHydration',
    });
    fireAndForget(flushSessionDraft({ scope: input.scope, address }), { tag: 'newSessionDraftRepository.flush' });
}
