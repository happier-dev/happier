import { VoiceConversationBirthV1Schema } from '../../voice/voiceConversationBirthV1.js';
import { SideChatCurrentUiRouteV1Schema } from '../../plugins/ui/currentUiContextRoute.js';
import { MachineInstallationProofV1Schema } from '../../machines/identity/installationKeySchemas.js';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { CodingPromptBehaviorOverridesV1Schema } from '../../prompts/codingPromptBehaviorV1.js';
import { ProjectSessionDefaultsContextSelectionV1Schema } from '../../projects/projectSessionDefaultsSelectionV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { createStoredReadSchema, defineStoredReadProjection } from '../../json/storedReadSchema.js';

import { AgentExecutionTargetV1Schema } from '../../agents/executionTargetV1.js';
import { ConnectedServiceBindingsV2IngressSchema } from '../../connect/connectedServiceBindings.js';
import { readCapabilitySelectionCarrierV1, SessionCapabilitySelectionAuthoringV1Schema } from '../../reach/sessionCapabilitySelectionV1.js';
import { SessionModelSelectionSchema } from '../../providers/selection/schemas.js';
import { AgentSessionConfigurationSnapshotV1Schema } from '../../runtime/agentSessionConfigurationV1.js';
import { AgentSessionToolPolicyShapeV1 } from '../../runtime/permissionIntentV1.js';
import { AgentSessionStartupInstructionsMarkerV1Schema } from '../../runtime/agentSessionStartupInstructionsV1.js';
import { SessionAuthoringTerminalV1Schema, SessionAuthoringCheckoutCreationDraftV1Schema } from '../authoring/creationFieldsV1.js';
import { SessionCreationTagV1Schema, deriveSessionCreationTagV1, type SessionCreationTagV1 } from './sessionCreationIdentityV1.js';
import { SessionOrganizationPlacementV1Schema } from './sessionOrganizationPlacementV1.js';
import { AdmittedPresetSecretBindingsV1Schema, SecretReferenceOverlayV1Schema } from '../../profiles/secretReferenceOverlayV1.js';
import { SessionDirectoryIntentV1Schema, refineSessionDirectoryIntentCheckoutV1 } from './sessionDirectoryIntentV1.js';
import { SessionIdentityAdditionsV1Schema } from '../identity/sessionBotV1.js';
import { TranscriptToolCallsSchema } from '../metadata/transcriptToolCalls.js';
import { SessionPromptStackV1Schema } from '../context/sessionContextV1.js';
import { ManagedControllerV1Schema } from '../../machines/managed/managedResourceDependencyV1.js';
import { SessionDiscussionParticipantV1Schema } from './sessionDiscussionParticipantV1.js';
import { SessionAuthoringSelectionFieldsV1 } from '../authoring/selectionFieldsV1.js';
import { ManagedWorkspaceAddressV2Schema, WorkspaceAddressV2Schema } from '../../workspaces/workspaceRefV1.js';
import { ResolvedSessionProjectFilesV1Schema } from '../../machines/machineIsolationV1.js';
import { SessionInPlaceWorkspaceSelectionV1Schema, SessionManagedTargetPlacementV1Schema } from './sessionPlacementSelectionV1.js';
import { SessionProjectFilesSourceV1Schema } from './sessionProjectFilesSourceV1.js';
import { SessionRetainedCopyFactV1Schema } from './sessionRetainedCopyV1.js';
import { WorkspaceManifestSchema } from '../../workspaces/manifestSchema.js';
import { WorkspaceContentPolicyV1Schema } from '../control/handoff/workspaceSyncSchemas.js';
import { ScmHostingRepositoryIdentityV1Schema } from '../../scm/hostingRepositoryIdentity.js';
import { SessionRecordAssociationKeyV1Schema } from '../listing/recordHistory.js';

/** Exact materialized copy endpoints; Session metadata already owns this private origin. */
export const SessionProjectFilesOriginV1Schema = lazyZodSchema(() => z.strictObject({
  sourceWorkspace: WorkspaceAddressV2Schema,
  targetWorkspace: WorkspaceAddressV2Schema,
  baseline: z.optional(WorkspaceManifestSchema),
  contentPolicyDigest: z.optional(WorkspaceContentPolicyV1Schema.shape.policyDigest),
  existingCopy: z.optional(z.strictObject({
    revision: SessionRetainedCopyFactV1Schema.shape.revision,
    localChangeCount: SessionRetainedCopyFactV1Schema.shape.localChangeCount,
  })),
}));
export type SessionProjectFilesOriginV1 = z.infer<typeof SessionProjectFilesOriginV1Schema>;

/** Private exact Git checkout identity retained for clean archive retirement. */
export const SessionManagedGitCheckoutV1Schema = lazyZodSchema(() => z.strictObject({
  repository: ScmHostingRepositoryIdentityV1Schema,
  targetWorkspace: WorkspaceAddressV2Schema,
  checkoutPath: z.string().check(z.trim(), z.minLength(1)),
}));
export type SessionManagedGitCheckoutV1 = z.infer<typeof SessionManagedGitCheckoutV1Schema>;

/** Immutable birth provenance, validated against Home's admitted resource before Session creation. */
export const SessionManagedCreationV1Schema = lazyZodSchema(() => z.strictObject({
  homeId: z.string().check(z.trim(), z.minLength(1)),
  managedId: z.string().check(z.trim(), z.minLength(1)),
  controller: z.optional(ManagedControllerV1Schema),
}));
export type SessionManagedCreationV1 = z.infer<typeof SessionManagedCreationV1Schema>;

// Optional sideband so a new creator can still use an older Home's strict create body.
export const SESSION_LAUNCH_HEADER_V1 = 'x-happier-session-launch-v1';
export const SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE = 'session-content-root-upgrade-pending';
/** Run on the refused computer, it confirms that computer's Account key and keeps its Machine. It asks for the recovery key. */
export const SESSION_CONTENT_ROOT_UPGRADE_COMMAND = 'happier auth recovery-key login --force --keep-machine-id';

export const SessionLaunchHeaderV1Schema = lazyZodSchema(() => z.strictObject({
    machineId: z.optional(z.string().check(z.minLength(1), z.maxLength(191))),
    installationId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(191))),
    preparedFirstMessage: z.optional(z.literal(true)),
    profileDigest: z.optional(z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/))),
}));
export type SessionLaunchHeaderV1 = z.infer<typeof SessionLaunchHeaderV1Schema>;

export function readSessionLaunchHeaderV1(raw: unknown): SessionLaunchHeaderV1 | undefined {
    if (typeof raw !== 'string') return undefined;
    try {
        const parsed = SessionLaunchHeaderV1Schema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : undefined;
    } catch {
        return undefined;
    }
}

export const MANAGED_SESSION_BIRTH_HEADER_V1 = 'x-happier-managed-session-birth';

export const ManagedSessionBirthProofV1Schema = lazyZodSchema(() => z.strictObject({
    machineId: z.string().check(z.minLength(1)),
    proof: MachineInstallationProofV1Schema,
}));
export type ManagedSessionBirthProofV1 = z.infer<typeof ManagedSessionBirthProofV1Schema>;

export function readManagedSessionBirthProofHeaderV1(header: unknown): ManagedSessionBirthProofV1 | undefined {
    if (typeof header !== 'string') return undefined;
    try {
        const parsed = ManagedSessionBirthProofV1Schema.safeParse(JSON.parse(header));
        return parsed.success ? parsed.data : undefined;
    } catch {
        return undefined;
    }
}

export function buildManagedSessionBirthProofPayloadV1(input: Readonly<{
    accountId: string;
    machineId: string;
    installationId: string;
    body: unknown;
}>) {
    return {
        version: 1 as const,
        accountId: input.accountId,
        machineId: input.machineId,
        installationId: input.installationId,
        managedSessionBirth: {
            requestBodyDigest: computeCanonicalDomainSeparatedDigest('happier-managed-session-birth-v1', [
                createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(input.body)),
            ]),
        },
    };
}

const createSessionCreationImmutableRecipeSchema = () => z.strictObject({
  ...AgentSessionToolPolicyShapeV1,
  recordAssociationKey: z.optional(SessionRecordAssociationKeyV1Schema),
  execution: z.strictObject({
    machineId: z.string().check(z.trim(), z.minLength(1)),
    directory: SessionDirectoryIntentV1Schema,
  }),
  organization: SessionOrganizationPlacementV1Schema,
  agentTarget: AgentExecutionTargetV1Schema,
  modelSelection: z.nullable(SessionModelSelectionSchema),
  profileId: z.nullable(z.string().check(z.trim(), z.minLength(1))),
  approvalProfileId: z.optional(SessionAuthoringSelectionFieldsV1.approvalProfileId),
  /** Host-resolved creation provenance; absent from public launch selections. */
  approvalProfileTeamOrGroupDerived: z.optional(z.boolean()),
  identity: z.optional(SessionIdentityAdditionsV1Schema),
  memoryEnabled: z.optional(z.boolean()),
  promptStack: z.optional(SessionPromptStackV1Schema),
  managedCreation: z.optional(SessionManagedCreationV1Schema),
  /** Accepted guest checkout for a Session that runs in place. */
  inPlaceWorkspace: z.optional(z.extend(ManagedWorkspaceAddressV2Schema, {
    agent: SessionInPlaceWorkspaceSelectionV1Schema.shape.agent,
  })),
  /** The target a start named itself, kept so that reopening returns there. A cloned checkout replaces its folder. */
  managedTargetPlacement: z.optional(SessionManagedTargetPlacementV1Schema),
  /** Handed off out of the target it was created in; that target no longer takes it back. */
  managedPlacementEnded: z.optional(z.literal(true)),
  projectFiles: z.optional(ResolvedSessionProjectFilesV1Schema),
  projectFilesSource: z.optional(SessionProjectFilesSourceV1Schema),
  projectFilesOrigin: z.optional(SessionProjectFilesOriginV1Schema),
  managedGitCheckout: z.optional(SessionManagedGitCheckoutV1Schema),
  /** Internal derivation only; public spawn input cannot author this provenance. */
  managedCreationOrigin: z.optional(z.enum(['machine_policy', 'session_defaults'])),
  nativeSandboxOrigin: z.optional(z.enum(['machine_policy', 'session_defaults'])),
  checkoutCreationDraft: z.optional(SessionAuthoringCheckoutCreationDraftV1Schema),
  discussionParticipant: z.optional(SessionDiscussionParticipantV1Schema),
  secretReferenceOverlay: z.optional(SecretReferenceOverlayV1Schema),
  admittedPresetSecretBindingsV1: z.optional(AdmittedPresetSecretBindingsV1Schema),
  requestedPermissionMode: z.nullable(z.string().check(z.trim(), z.minLength(1))),
  agentModeId: z.nullable(z.string().check(z.trim(), z.minLength(1))),
  configuration: z.nullable(AgentSessionConfigurationSnapshotV1Schema),
  connectedServices: z.nullable(ConnectedServiceBindingsV2IngressSchema),
  capabilitySelection: z.nullable(SessionCapabilitySelectionAuthoringV1Schema),
  transcriptStorage: SessionAuthoringSelectionFieldsV1.transcriptStorage,
  terminal: z.nullable(SessionAuthoringTerminalV1Schema),
  initialVoiceConversation: z.optional(VoiceConversationBirthV1Schema),
  initialToolCalls: z.optional(TranscriptToolCallsSchema),
  codingPromptBehaviorOverrides: z.optional(CodingPromptBehaviorOverridesV1Schema),
  projectContext: z.optional(ProjectSessionDefaultsContextSelectionV1Schema),
  sideChatUiRouteV1: z.optional(SideChatCurrentUiRouteV1Schema),
  agentSessionStartupInstructionsMarkerV1:
    z.nullable(AgentSessionStartupInstructionsMarkerV1Schema),
  checkout: z.nullable(z.strictObject({
    kind: z.literal('git_worktree'),
    finalDirectory: z.string().check(z.trim(), z.minLength(1)),
    baseRef: z.nullable(z.string().check(z.trim(), z.minLength(1))),
    branchMode: z.enum(['new', 'existing']),
    /** Actual realization evidence, not a requested base or retry identity. */
    branchName: z.optional(z.nullable(z.string())),
  })),
}).check(z.superRefine((recipe, context) => refineSessionDirectoryIntentCheckoutV1(
  { directory: recipe.execution.directory, checkoutCreationDraft: recipe.checkoutCreationDraft ?? recipe.checkout },
  context,
  ['checkout'],
)));
export const SessionCreationImmutableRecipeV1Schema = lazyZodSchema(createSessionCreationImmutableRecipeSchema);
defineStoredReadProjection(SessionCreationImmutableRecipeV1Schema, () => z.pipe(z.transform((value: unknown) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const recipe = value as Record<string, unknown>;
  let capabilitySelection = recipe.capabilitySelection;
  // Retained creation provenance used the MCP-only carrier before capabilities
  // converged. Missing or malformed provenance must not become defaults.
  if (capabilitySelection === undefined && recipe.mcpSelection !== undefined) {
    if (recipe.mcpSelection === null) capabilitySelection = null;
    else if (typeof recipe.mcpSelection === 'object' && !Array.isArray(recipe.mcpSelection)) {
      capabilitySelection = readCapabilitySelectionCarrierV1(recipe) ?? undefined;
    }
  }
  const execution = recipe.execution;
  return {
    ...recipe,
    ...(capabilitySelection === undefined ? {} : { capabilitySelection }),
    ...(execution && typeof execution === 'object' && !Array.isArray(execution) && 'directory' in execution
      && typeof execution.directory === 'string'
      ? { execution: { ...execution, directory: { kind: 'path', path: execution.directory } } } : {}),
  };
}), createStoredReadSchema(createSessionCreationImmutableRecipeSchema())));
export type SessionCreationImmutableRecipeV1 = z.infer<
  typeof SessionCreationImmutableRecipeV1Schema
>;

export const SessionCreationCorrespondenceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  sessionCreationTag: SessionCreationTagV1Schema,
  recipe: SessionCreationImmutableRecipeV1Schema,
  /** Host-stamped birth evidence for one original External Action submission. */
  externalActionRequestDigest: z.optional(z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u))),
}));
export type SessionCreationCorrespondenceV1 = z.infer<
  typeof SessionCreationCorrespondenceV1Schema
>;
export const SessionCreationCorrespondenceV1ReadSchema = createStoredReadSchema(SessionCreationCorrespondenceV1Schema);

export function readSessionCreationCorrespondence(metadata: unknown): SessionCreationCorrespondenceV1 | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const marker = (metadata as Record<string, unknown>).sessionCreationCorrespondenceV1;
  if (marker === undefined || marker === null) return null;
  const correspondence = SessionCreationCorrespondenceV1ReadSchema.safeParse(marker);
  return correspondence.success ? correspondence.data : null;
}

/** A placed Session can outlive the workspace holder that serves it. */
export function requiresManagedSessionWorkspace(metadata: unknown): boolean {
  const recipe = readSessionCreationCorrespondence(metadata)?.recipe;
  return recipe !== undefined && (recipe.inPlaceWorkspace !== undefined || !recipe.managedPlacementEnded && (recipe.managedTargetPlacement !== undefined
    || recipe.projectFilesOrigin?.targetWorkspace.kind === 'managed'
    || recipe.managedCreationOrigin !== undefined && recipe.managedCreation !== undefined));
}

export function normalizeSessionCreationOrganizationPlacementV1(
  input: z.input<typeof SessionOrganizationPlacementV1Schema> | undefined,
): z.output<typeof SessionOrganizationPlacementV1Schema> {
  const parsed = SessionOrganizationPlacementV1Schema.parse(
    input ?? { folderId: null, tagIds: [] },
  );
  return {
    folderId: parsed.folderId,
    tagIds: [...parsed.tagIds].sort((left, right) => left.localeCompare(right)),
  };
}

export function sessionCreationCorrespondenceMatchesV1(
  left: unknown,
  right: unknown,
): boolean {
  const parsedLeft = SessionCreationCorrespondenceV1ReadSchema.safeParse(left);
  const parsedRight = SessionCreationCorrespondenceV1ReadSchema.safeParse(right);
  return parsedLeft.success
    && parsedRight.success
    && namesSameTarget(parsedLeft.data.recipe.managedTargetPlacement, parsedRight.data.recipe.managedTargetPlacement)
    && sameStrictJsonValue(semanticCorrespondence(parsedLeft.data), semanticCorrespondence(parsedRight.data),
      { omitUndefinedObjectMembers: true });
}

/** The folder follows the checkout made there; a record from before the target was kept says nothing. */
function namesSameTarget(left?: Readonly<{ managedId: string }>, right?: Readonly<{ managedId: string }>): boolean {
  return !left || !right || left.managedId === right.managedId;
}

function semanticCorrespondence(value: SessionCreationCorrespondenceV1) {
  const { externalActionRequestDigest: _birthEvidence, recipe: birthRecipe, ...identity } = value;
  const { branchName: _observedBranch, ...checkout } = birthRecipe.checkout ?? {};
  const {
    projectFilesOrigin: _materializedOrigin,
    managedGitCheckout: _materializedCheckout,
    managedTargetPlacement: _materializedPlacement,
    managedPlacementEnded: _handedOff,
    // Re-added below in one position, so presence alone cannot change the comparison.
    codingPromptBehaviorOverrides: _promptOverrides,
    inPlaceWorkspace,
    ...recipe
  } = birthRecipe;
  const { agent, ...workspace } = inPlaceWorkspace ?? {};
  return {
    ...identity,
    recipe: {
      ...recipe,
      ...(inPlaceWorkspace ? { inPlaceWorkspace: { ...workspace, agent: agent ?? 'workspace' } } : {}),
      checkout: birthRecipe.checkout ? checkout : null,
      ...normalizeSessionCreationLaunchIdentityV1(birthRecipe),
    },
  };
}

/**
 * Launch meaning shared by every birth comparison. An omitted coding prompt
 * override and `{}` both inherit every setting: ordinary Start supplies `{}`,
 * while older and reserved recipes omit the field.
 */
export function normalizeSessionCreationLaunchIdentityV1(
  input: SessionCreationSelections & Readonly<Pick<SessionCreationImmutableRecipeV1, 'codingPromptBehaviorOverrides'>>,
) {
  return {
    ...normalizeSessionCreationSelectionIdentityV1(input),
    codingPromptBehaviorOverrides: input.codingPromptBehaviorOverrides ?? {},
  };
}

type SessionCreationSelections = Readonly<Partial<Pick<SessionCreationImmutableRecipeV1, 'modelSelection' | 'configuration'>>>;

/** Ordering times govern later edits, not the meaning of an initial launch retry. */
export function normalizeSessionCreationSelectionIdentityV1(input: SessionCreationSelections): SessionCreationSelections {
  return {
    ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection
      ? { ...input.modelSelection, updatedAt: 0 } : null }),
    ...(input.configuration === undefined ? {} : { configuration: input.configuration ? {
      ...input.configuration,
      mode: { ...input.configuration.mode, updatedAtMs: 0 },
      model: { ...input.configuration.model, updatedAtMs: 0 },
      permissionIntent: { ...input.configuration.permissionIntent, updatedAtMs: 0 },
      options: Object.fromEntries(Object.entries(input.configuration.options).map(([id, option]) =>
        [id, { ...option, updatedAtMs: 0 }])),
    } : null }),
  };
}

export type SessionCreationRecipeInputV1 = Pick<SessionCreationImmutableRecipeV1, 'execution' | 'organization' | 'agentTarget'>
  & Partial<Omit<SessionCreationImmutableRecipeV1, 'execution' | 'organization' | 'agentTarget' | 'allowedTools'>>
  & Readonly<{ allowedTools?: Readonly<SessionCreationImmutableRecipeV1['allowedTools']> }>;

/** Shared immutable birth producer for ordinary Actions and host-owned Session creation. */
export function buildSessionCreationCorrespondence(input: Readonly<{
  identity: Readonly<{ sessionCreationTag: SessionCreationTagV1 }>
    | Readonly<{ callerCreationNamespace: string; creationKey: string }>;
  recipe: SessionCreationRecipeInputV1;
}>): SessionCreationCorrespondenceV1 {
  const sessionCreationTag = 'sessionCreationTag' in input.identity ? input.identity.sessionCreationTag
    : deriveSessionCreationTagV1(input.identity);
  return SessionCreationCorrespondenceV1Schema.parse({ v: 1, sessionCreationTag, recipe: {
    modelSelection: null, profileId: null, requestedPermissionMode: null, agentModeId: null, configuration: null,
    connectedServices: null, capabilitySelection: null, transcriptStorage: null, terminal: null,
    agentSessionStartupInstructionsMarkerV1: null, checkout: null,
    ...input.recipe,
  } });
}
