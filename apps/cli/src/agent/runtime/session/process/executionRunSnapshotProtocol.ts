import { SessionCreationTagV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SessionAuthoringCheckoutCreationDraftV1Schema } from '@happier-dev/protocol/sessions/authoring/creationFieldsV1';
import { NativeSessionDirectoryResultSchema } from '@/rpc/handlers/fileSystem/sessionDirectoryEffect';
import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { AgentExecutionTargetV1Schema } from '@happier-dev/protocol/agents/executionTargetV1';
import { lazyActionSpecArray, memoizeActionSpecValue } from '@happier-dev/protocol/actions/lazyActionSpecValue';
import { z } from 'zod/mini';
import { z as zMini } from 'zod/mini';
import { BackendTargetRefV2Schema } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { PluginExecutionRunProfileContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/executionRunProfiles';
import { PluginSourceCustodyV1Schema } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import { AgentExecutionRunRunnerBindingV1Schema } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { AgentRuntimeDaemonSessionDescriptorV1Schema } from './agentRuntimeRunnerProtocol';
import { ReviewScmScopeV1Schema } from '@happier-dev/protocol/reviews/scope';
import { ExecutionRunScmCommitMessageInputV1Schema, ExecutionRunScmCommitMessageScopeV1Schema } from '@happier-dev/protocol/execution/runs/startRequest';
import { ScmWorkingSnapshotSchema, ScmCommitOidSchema, ScmCommitExpectedRefSchema, ScmOperationErrorCodeSchema } from '@happier-dev/protocol/scm';
import { ProviderModelDescriptorV1Schema } from '@happier-dev/protocol/models/descriptor';
import { CapabilitySupportSchema } from '@happier-dev/protocol/providers/capabilities/v1';
import { PersonalSessionModelRefSchema } from '@happier-dev/protocol/providers/selection/v2';
import { ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import { AgentSessionProviderBindingV1Schema } from '@happier-dev/protocol/providers/sessions/agentSessionProviderBindingV1';
import { SessionEnvOverlayV1Schema } from '@happier-dev/protocol/spawn/envOverlay';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { AgentProbeModelSchema } from '@happier-dev/protocol/capabilities/agentProbeObservation';
import { PortableRuntimeDescriptorV1Schema } from '@happier-dev/protocol/sessions/metadata/runtimeDescriptorV1';
import { RunSecretReferenceOverlayV1Schema } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { AcpConfigOptionOverridesV1Schema } from '@happier-dev/protocol/sessions/metadata/overrides';
import { TeamCredentialProviderModelSelectionV1Schema, TeamCredentialRequestProtocolKindV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { RequesterWorkAttributionV1Schema } from '@happier-dev/protocol/machines/requesterWorkAttributionV1';

export const ExecutionRunNativeRequesterIdentitySchema = z.strictObject({
  kind: z.literal('isolated'),
  requester: asHostProtocolZod(RequesterWorkAttributionV1Schema),
  separationRequired: z.boolean(),
});
export type ExecutionRunNativeRequesterIdentity = z.infer<typeof ExecutionRunNativeRequesterIdentitySchema>;

const SharedRunWorkspaceDraftSchema = lazyZodSchema(() => z.strictObject({
  sessionCreationTag: asHostProtocolZod(SessionCreationTagV1Schema),
  displayName: asHostProtocolZod(SessionAuthoringCheckoutCreationDraftV1Schema.shape.displayName),
  baseRef: z.optional(asHostProtocolZod(SessionAuthoringCheckoutCreationDraftV1Schema.shape.baseRef)),
}));
export type SharedRunWorkspaceDraft = z.infer<typeof SharedRunWorkspaceDraftSchema>;

const StrictBackendTargetRefV2Schema = lazyZodSchema(() => zMini.pipe(
  zMini.strictObject(BackendTargetRefV2Schema.shape),
  BackendTargetRefV2Schema,
));

const ProviderLaunchRequestShape = {
  runnerAgentTarget: z.optional(asHostProtocolZod(AgentExecutionTargetV1Schema)),
  backgroundTaskDirect: z.optional(z.union([z.literal(true), z.literal('voice_auto')])),
  selection: z.optional(asHostProtocolZod(PersonalSessionModelRefSchema)),
  teamCredentialModel: z.optional(asHostProtocolZod(TeamCredentialProviderModelSelectionV1Schema)),
  sessionConfigOptionOverrides: z.optional(asHostProtocolZod(AcpConfigOptionOverridesV1Schema)),
  backendTarget: asHostProtocolZod(StrictBackendTargetRefV2Schema),
  agentId: z.string().check(z.minLength(1)), runId: z.string().check(z.minLength(1)), controllerOccurrenceId: z.optional(z.string().check(z.minLength(1))),
  connectedServices: z.optional(z.nullable(asHostProtocolZod(ConnectedServiceBindingsV2Schema))),
};
const ProviderLaunchRefusalShape = {
  ok: z.literal(false), providerError: asHostProtocolZod(ProviderErrorV1Schema), childChoiceRequired: z.boolean(),
};

// Host-private optional operations. Older daemons reject unknown operations;
// that refusal cannot be interpreted as an empty executable snapshot.
export const RUNNER_EXECUTION_RUN_SNAPSHOT_OPERATIONS = lazyActionSpecArray(() => [
  z.strictObject({ kind: z.literal('execution_run.snapshot.acquire_v1'),
    backendTarget: z.optional(asHostProtocolZod(StrictBackendTargetRefV2Schema)),
    runnerAgentTarget: z.optional(asHostProtocolZod(AgentExecutionTargetV1Schema)),
    // The authenticated host runner carries its admitted Agent identity, without
    // Account credentials or person break-glass. Null records withheld custody.
    nativeRequester: z.optional(z.nullable(ExecutionRunNativeRequesterIdentitySchema)),
    // The authenticated runner carries the SCM shelf owner from Run admission.
    // Native launch qualification serves a separate purpose and can be withheld.
    scmRequesterAccountId: z.optional(z.string().check(z.minLength(1))),
    // Names, never values, of the Saved Secrets picked for this Run.
    pickedSecretNames: z.optional(z.array(z.string().check(z.minLength(1)))) }),
  z.strictObject({ kind: z.literal('execution_run.snapshot.release_v1'), snapshotId: z.uuid() }),
  z.strictObject({ kind: z.literal('execution_run.native_offered_model.read_v1'),
    backendTarget: asHostProtocolZod(StrictBackendTargetRefV2Schema), modelId: z.string().check(z.minLength(1)),
    cwd: z.string().check(z.minLength(1)), runtimeDescriptorV1: z.optional(asHostProtocolZod(PortableRuntimeDescriptorV1Schema)),
    connectedServices: z.optional(z.nullable(asHostProtocolZod(ConnectedServiceBindingsV2Schema))),
    secretReferenceOverlay: z.optional(asHostProtocolZod(RunSecretReferenceOverlayV1Schema)) }),
  z.strictObject({ kind: z.literal('execution_run.shared_workspace.prepare_v1'), draft: SharedRunWorkspaceDraftSchema }),
  z.strictObject({ kind: z.literal('execution_run.review_scm_scope.resolve_v1'),
    cwd: z.string().check(z.minLength(1)), intentInput: z.optional(z.unknown()) }),
  z.strictObject({ kind: z.literal('execution_run.commit_message_context.resolve_v1'),
    workingDirectory: z.string().check(z.minLength(1)),
    maxFiles: asHostProtocolZod(zMini.nonoptional(ExecutionRunScmCommitMessageInputV1Schema.shape.maxFiles)),
    maxTotalDiffChars: asHostProtocolZod(zMini.nonoptional(ExecutionRunScmCommitMessageInputV1Schema.shape.maxTotalDiffChars)),
    scope: z.optional(asHostProtocolZod(ExecutionRunScmCommitMessageScopeV1Schema)),
  }),
  z.strictObject({ kind: z.literal('execution_run.scm_commit_target.capture_v1'), cwd: z.string().check(z.minLength(1)),
    comparisonRepositoryRoot: z.optional(z.string().check(z.minLength(1))) }),
  // Compatibility acknowledgement for surviving older Session runners; launch
  // authorization belongs exclusively to execution_run.provider.prepare_v1.
  z.strictObject({ kind: z.literal('execution_run.provider.admit_v1'), ...ProviderLaunchRequestShape,
    expectedAccountSettingsScopeKey: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('execution_run.provider.prepare_v1'), ...ProviderLaunchRequestShape,
    expectedAccountSettingsScopeKey: z.optional(z.string().check(z.minLength(1))),
    providerConnectedServices: z.optional(asHostProtocolZod(ConnectedServiceBindingsV2Schema)) }),
  z.strictObject({ kind: z.literal('execution_run.provider.revalidate_v1') }),
  z.strictObject({ kind: z.literal('execution_run.provider.generate_background_task_v1'), prompt: z.string() }),
  z.strictObject({ kind: z.literal('execution_run.provider.release_v1') }),
] as const);

const readSnapshotOperationKinds = memoizeActionSpecValue(() => new Set<string>(
  RUNNER_EXECUTION_RUN_SNAPSHOT_OPERATIONS.flatMap(schema => schema.shape.kind.def.values),
));

export function isRunnerExecutionRunSnapshotOperationKind(kind: string): boolean {
  return readSnapshotOperationKinds().has(kind);
}

export const RunnerExecutionRunSnapshotV1Schema = z.strictObject({
  kind: z.literal('execution_run.snapshot'), snapshotId: z.uuid(),
  agent: z.optional(z.strictObject({ descriptor: AgentRuntimeDaemonSessionDescriptorV1Schema,
    binding: AgentExecutionRunRunnerBindingV1Schema })),
  runnerAgent: z.optional(z.strictObject({ backendTarget: asHostProtocolZod(StrictBackendTargetRefV2Schema), descriptor: AgentRuntimeDaemonSessionDescriptorV1Schema,
    binding: AgentExecutionRunRunnerBindingV1Schema })),
  profiles: z.array(z.strictObject({ pluginId: z.string().check(z.minLength(1)),
    sourceCustody: asHostProtocolZod(PluginSourceCustodyV1Schema),
    definition: asHostProtocolZod(PluginExecutionRunProfileContributionV2Schema) })),
});
export const RUNNER_EXECUTION_RUN_SNAPSHOT_RESULTS = [
  RunnerExecutionRunSnapshotV1Schema,
  z.strictObject({ kind: z.literal('execution_run.snapshot.released') }),
  z.strictObject({ kind: z.literal('execution_run.native_offered_model'), model: z.nullable(asHostProtocolZod(AgentProbeModelSchema)) }),
  z.strictObject({ kind: z.literal('execution_run.shared_workspace.prepared'), result: NativeSessionDirectoryResultSchema }),
  z.strictObject({ kind: z.literal('execution_run.review_scm_scope'),
    scope: asHostProtocolZod(ReviewScmScopeV1Schema) }),
  z.strictObject({ kind: z.literal('execution_run.commit_message_context'), context: z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), snapshot: asHostProtocolZod(ScmWorkingSnapshotSchema),
      diffsByPath: z.array(z.strictObject({ path: z.string(), diff: z.string() })) }),
    z.strictObject({ ok: z.literal(false), errorCode: z.string(), error: z.string() }),
  ]) }),
  z.strictObject({ kind: z.literal('execution_run.provider.admitted'), ok: z.literal(true) }),
  z.strictObject({ kind: z.literal('execution_run.provider.admitted'), ...ProviderLaunchRefusalShape }),
  z.strictObject({ kind: z.literal('execution_run.provider.prepared'),
    ok: z.literal(true),
    backgroundTaskGeneration: z.optional(z.literal(true)),
    voiceStreamingEndpoint: z.optional(z.strictObject({
      endpointUrl: z.string(), credentialHeader: z.string(), credentialValue: z.string(), modelId: z.string(),
      route: z.strictObject({ kind: asHostProtocolZod(TeamCredentialRequestProtocolKindV1Schema), path: z.string(),
        backgroundTaskOutputTokenBudget: z.optional(z.number()) }),
      imageInput: z.optional(asHostProtocolZod(CapabilitySupportSchema)),
      thinkingControl: z.optional(asHostProtocolZod(ProviderModelDescriptorV1Schema.shape.thinkingControl)),
      modelSettings: z.optional(z.strictObject({ maxTokens: z.optional(z.nullable(z.number())),
        temperature: z.optional(z.nullable(z.number())) })),
    })),
    environmentOverlay: asHostProtocolZod(SessionEnvOverlayV1Schema),
    connectedServices: z.optional(z.nullable(asHostProtocolZod(ConnectedServiceBindingsV2Schema))),
    retainedConnectedServices: z.optional(asHostProtocolZod(ConnectedServiceBindingsV2Schema)),
    providerBinding: z.optional(asHostProtocolZod(AgentSessionProviderBindingV1Schema)),
    ordinaryNativeHome: z.optional(z.string().check(z.minLength(1))),
    additionalRedactionValues: z.array(z.string().check(z.minLength(1))),
  }),
  z.strictObject({ kind: z.literal('execution_run.provider.prepared'), ...ProviderLaunchRefusalShape }),
  z.strictObject({ kind: z.literal('execution_run.provider.background_task_result'), result: z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true), text: z.string() }),
    z.strictObject({ ok: z.literal(false), code: z.string().check(z.minLength(1)),
      providerError: z.optional(asHostProtocolZod(ProviderErrorV1Schema)) }),
  ]) }),
  z.strictObject({ kind: z.literal('execution_run.provider.revalidated'), result: z.discriminatedUnion('ok', [
    z.strictObject({ ok: z.literal(true) }),
    z.strictObject({ ok: z.literal(false), error: asHostProtocolZod(ProviderErrorV1Schema) }),
  ]) }),
  z.strictObject({ kind: z.literal('execution_run.provider.released') }),
  z.strictObject({ kind: z.literal('execution_run.scm_commit_target'), capture: z.discriminatedUnion('success', [
    z.strictObject({ success: z.literal(true), target: z.strictObject({
      headOid: z.nullable(asHostProtocolZod(ScmCommitOidSchema)),
      ref: asHostProtocolZod(ScmCommitExpectedRefSchema),
      baseTreeOid: asHostProtocolZod(ScmCommitOidSchema),
    }) }),
    z.strictObject({ success: z.literal(false), errorCode: z.optional(asHostProtocolZod(ScmOperationErrorCodeSchema)),
      error: z.optional(z.string()) }),
  ]) }),
] as const;
export type RunnerExecutionRunSnapshotV1 = z.infer<typeof RunnerExecutionRunSnapshotV1Schema>;
