import { z } from 'zod/mini';
export { HAPPIER_FOREGROUND_AGENT_RUNTIME_ADMISSION_FILE_ENV_KEY } from '@/agent/runtime/session/process/agentRuntimeRunnerEnvironment';

import { AgentIdV1Schema } from '@happier-dev/protocol/agents/agentIdV1';
import { AgentExecutionTargetV1Schema } from '@happier-dev/protocol/agents/executionTargetV1';
import { RuntimeDescriptorV1Schema } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { BackendTargetRefV2Schema } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import { SessionSpawnLaunchErrorV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import { SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { PluginSourceCustodyV1Schema } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import { SecretReferenceOverlayV1Schema, type SecretReferenceOverlayV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { ProfileRowRevisionV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { SessionModelSelectionSchema } from '@happier-dev/protocol/providers/selection/v2';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import type {
  AgentCliSessionCommandBuildInputV1,
  AgentCliSessionCommandOptionsV1,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { SessionInitialAccessDraftV1Schema } from '@happier-dev/protocol/sessions/access/sessionInitialAccessDraftV1';
import { SessionCreationTagV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SessionCreationCorrespondenceV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { MachinePoolSelectionOriginV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import { SessionTeamCredentialBindingIntentsV1Schema } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { AgentRuntimeDaemonSessionDescriptorV1Schema, AgentSessionConnectedAccountsV1Schema } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import { ConnectedServiceBindingsV2IngressSchema } from '@happier-dev/protocol/connect/connected-service-bindings';
import { ConnectedServicesBindingsIngressSchema } from '@/daemon/connectedServices/parseConnectedServicesBindings';
import { PromptStackEntryV1Schema } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import { ProjectSetupReviewV1Schema } from '@happier-dev/protocol/actions/projectSetupConsentFailure';
import { SESSION_PERMISSION_MODES } from '@happier-dev/protocol/sessions/metadata/sessionPermissionModes';

const BoundedIdSchema = z.string().check(z.trim(), z.minLength(1), z.maxLength(256));

export const FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH =
  '/agent-runtime/foreground/admit';
export const FOREGROUND_AGENT_RUNTIME_COMMIT_BIRTH_PATH =
  '/agent-runtime/foreground/commit-birth';
export const FOREGROUND_AGENT_RUNTIME_CLAIM_PATH =
  '/agent-runtime/foreground/claim';
export const FOREGROUND_AGENT_RUNTIME_RELEASE_PATH =
  '/agent-runtime/foreground/release';
export const FOREGROUND_AGENT_RUNTIME_SESSION_OPTIONS_PATH =
  '/agent-runtime/foreground/session-options';

const AgentCliSessionCommandParsedArgsV1Schema = z.strictObject({
  startingMode: z.optional(z.string()),
  directory: z.optional(z.string()),
  resume: z.optional(z.string()),
  agentArgs: z.array(z.string()),
});

export const AgentCliSessionCommandBuildInputV1Schema: z.ZodMiniType<AgentCliSessionCommandBuildInputV1> = z.strictObject({
  isExplicitCliSubcommand: z.boolean(),
  parsed: AgentCliSessionCommandParsedArgsV1Schema,
  settings: z.record(z.string(), StrictJsonValueSchema),
  pluginSettings: z.strictObject({
    account: z.optional(z.record(z.string(), StrictJsonValueSchema)),
    daemon: z.optional(z.record(z.string(), StrictJsonValueSchema)),
  }),
  environment: z.record(z.string(), z.string()),
  startOrigin: z.enum(['terminal', 'daemon']),
});

export const AgentCliSessionCommandOptionsV1Schema: z.ZodMiniType<AgentCliSessionCommandOptionsV1> = z.record(
  z.string(),
  StrictJsonValueSchema,
);

export const ForegroundAgentRuntimeAdmissionRequestV1Schema = z.strictObject({
  v: z.literal(1),
  attemptId: BoundedIdSchema,
  sessionId: BoundedIdSchema,
  existingSessionId: z.optional(BoundedIdSchema),
  sessionBirth: z.optional(z.strictObject({
    sessionCreationTag: z.optional(SessionCreationTagV1Schema),
    requireCommittedBirth: z.optional(z.literal(true)),
    sessionCreationCorrespondence: z.optional(SessionCreationCorrespondenceV1Schema),
    placementOrigin: z.optional(MachinePoolSelectionOriginV1Schema),
    initialTitle: z.optional(z.string().check(z.trim(), z.minLength(1))),
    initialAccess: z.optional(SessionInitialAccessDraftV1Schema),
    primaryTeamId: z.optional(z.nullable(BoundedIdSchema)),
    teamCredentialBindings: z.optional(SessionTeamCredentialBindingIntentsV1Schema),
    agentModeId: z.optional(BoundedIdSchema),
    agentModeUpdatedAt: z.optional(z.number()),
  })),
  foregroundPid: z.number().check(z.int(), z.positive()),
  directory: z.string().check(z.minLength(1), z.maxLength(32_768)),
  agentId: AgentIdV1Schema,
  backendTarget: BackendTargetRefV2Schema,
  /** Launch intent only; executable authority is still the admitted contribution. */
  agentTarget: z.optional(AgentExecutionTargetV1Schema),
  runtimeDescriptorV1: z.optional(RuntimeDescriptorV1Schema),
  permissionMode: z.optional(z.enum(SESSION_PERMISSION_MODES)),
  permissionModeUpdatedAt: z.optional(z.number()),
  profileId: z.optional(BoundedIdSchema),
  profileRecordRevision: z.optional(ProfileRowRevisionV1Schema),
  accountSettingsScopeKey: z.optional(z.string().check(z.minLength(1), z.maxLength(1_024))),
  accountSettingsVersion: z.optional(z.number().check(z.int(), z.nonnegative())),
  selection: z.optional(z.nullable(SessionModelSelectionSchema)),
  previousBinding: z.optional(z.nullable(SessionProviderBindingMetadataV1Schema)),
  connectedServices: ConnectedServicesBindingsIngressSchema,
  vendorResumeId: z.optional(BoundedIdSchema),
  /** Continuation locality only; this private intent never grants placement authority. */
  nativeFork: z.optional(z.literal(true)),
  /**
   * Optional one-shot, value-free Saved Secret reference override for this
   * launch. It carries references and revisions only; the daemon materializer
   * stays the sole resolver and the selected Profile is never written.
   *
   * The admission client checks daemon ownership with
   * `ensureDaemonRunningForSessionCommand()` first. A conflicting or
   * service-managed daemon may remain, so strict request parsing must reject
   * unsupported credential intent rather than silently launch differently.
   * The control client also refuses unsupported or invalid responses.
   */
  secretReferenceOverlay: z.optional(SecretReferenceOverlayV1Schema),
}).check(z.superRefine((value, ctx) => {
  if (value.existingSessionId !== undefined && value.sessionBirth !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['sessionBirth'], message: 'Session birth requires a fresh foreground launch' });
  }
  if (value.sessionBirth?.sessionCreationCorrespondence
    && value.sessionBirth.sessionCreationCorrespondence.sessionCreationTag !== value.sessionBirth.sessionCreationTag) {
    ctx.addIssue({ code: 'custom', path: ['sessionBirth', 'sessionCreationCorrespondence'], message: 'Session creation correspondence must match sessionCreationTag' });
  }
  if (
    value.profileId !== undefined
    && (
      value.accountSettingsScopeKey === undefined
      || value.accountSettingsVersion === undefined
    )
  ) {
    ctx.addIssue({
      code: "custom",
      path: ['profileId'],
      message:
        'Foreground Profile admission requires an exact account settings scope and version',
    });
  }
  if (value.secretReferenceOverlay !== undefined && value.profileId === undefined) {
    // The overlay overrides Profile-declared secret requirement bindings, so
    // without a selected Profile there is nothing declared to override.
    ctx.addIssue({
      code: "custom",
      path: ['secretReferenceOverlay'],
      message:
        'A Saved Secret reference overlay requires an exact selected profileId',
    });
  }
  if (value.profileRecordRevision !== undefined && value.profileId === undefined) {
    ctx.addIssue({ code: "custom", path: ['profileRecordRevision'],
      message: 'A Profile revision requires an exact selected profileId' });
  }
}));

export type ForegroundAgentRuntimeAdmissionRequestV1 =
  z.infer<typeof ForegroundAgentRuntimeAdmissionRequestV1Schema>;

export type ForegroundAgentRuntimeAdmissionOwnerRequestV1 =
  ForegroundAgentRuntimeAdmissionRequestV1
  & Readonly<{ machineId: string }>;

/** Project admission is independent of Provider authentication and contains no launch material. */
export const ForegroundProjectAgentLaunchRefusalV1Schema = z.strictObject({
  code: z.literal('project_agent_launch_refused'),
  reason: z.string().check(z.regex(/^[a-z][a-z0-9_]*$/iu)),
  setupReview: z.optional(ProjectSetupReviewV1Schema),
});

export type ForegroundProjectAgentLaunchRefusalV1 =
  z.infer<typeof ForegroundProjectAgentLaunchRefusalV1Schema>;

const ForegroundSessionCreationSchema = z.strictObject({
  sessionId: BoundedIdSchema,
  attachFilePath: z.string().check(z.minLength(1), z.maxLength(32_768)),
});

const PendingForegroundBirthSchema = z.strictObject({
  kind: z.literal('pending'),
  sessionCreationTag: SessionCreationTagV1Schema,
  projectPlacement: z.optional(z.union([
    z.strictObject({ projectKey: z.null() }),
    z.strictObject({ projectKey: BoundedIdSchema, workspaceId: BoundedIdSchema, projectSourceId: z.optional(BoundedIdSchema) }),
  ])),
  codingSources: z.optional(z.strictObject({
    profileId: z.nullable(BoundedIdSchema),
    accountEntries: z.array(PromptStackEntryV1Schema),
    profileEntries: z.array(PromptStackEntryV1Schema),
  })),
});

export const FOREGROUND_ADMISSION_HOME_OBSERVATION_ACCEPT = 'application/json;happier-foreground-home-observation=v1';

export const ForegroundAgentRuntimeAdmissionResponseV1Schema =
  z.discriminatedUnion('ok', [
    z.strictObject({
      ok: z.literal(true),
      capability: z.strictObject({
        attemptId: BoundedIdSchema,
        admissionFilePath: z.string().check(z.minLength(1), z.maxLength(32_768)),
        bootstrapFilePath: z.string().check(z.minLength(1), z.maxLength(32_768)),
        authorityFilePath: z.string().check(z.minLength(1), z.maxLength(32_768)),
        descriptor: AgentRuntimeDaemonSessionDescriptorV1Schema,
      }),
      sessionCreation: z.optional(ForegroundSessionCreationSchema),
      silentHome: z.optional(z.url()),
      birth: z.optional(PendingForegroundBirthSchema),
      launchPolicy: z.strictObject({
        modelSelection: z.optional(z.nullable(SessionModelSelectionSchema)),
        permissionMode: z.optional(z.enum(SESSION_PERMISSION_MODES)),
        permissionModeUpdatedAt: z.optional(z.number()),
        reservedEnvironmentVariableNames: z.array(BoundedIdSchema).check(z.maxLength(256)),
        profileSecretRequirementNamesMissingBinding:
          z.array(BoundedIdSchema).check(z.maxLength(256)),
        nativeHomeSourceEnvironmentKey: z.optional(z.union([BoundedIdSchema, z.array(BoundedIdSchema).check(z.minLength(1))])),
        /** Another person's Session: the terminal keeps its own exports out of it. */
        withholdsHostEnvironment: z.optional(z.literal(true)),
      }),
    }),
    z.strictObject({
      ok: z.literal(false),
      error: z.union([ProviderErrorV1Schema, ForegroundProjectAgentLaunchRefusalV1Schema, SessionSpawnLaunchErrorV1Schema]),
      /** New terminal starts on a policy Machine use the canonical spawn Action. */
      sessionSpawnRequired: z.optional(z.strictObject({ machineId: BoundedIdSchema })),
    }),
  ]).check(z.refine(answer => !answer.ok || !answer.birth || answer.sessionCreation !== undefined, {
    message: 'A pending birth requires an attach file for the admitted Session',
  }));

export type ForegroundAgentRuntimeAdmissionResponseV1 =
  z.infer<typeof ForegroundAgentRuntimeAdmissionResponseV1Schema>;

type Admitted = Extract<ForegroundAgentRuntimeAdmissionResponseV1, { ok: true }>;

export type BirthPending = Omit<Admitted, 'birth' | 'sessionCreation'> & Readonly<{
  birth: z.infer<typeof PendingForegroundBirthSchema>;
  sessionCreation: NonNullable<Admitted['sessionCreation']>;
}>;

export const ForegroundPendingBirthRequestV1Schema = z.strictObject({
  attemptId: BoundedIdSchema,
  capability: z.string().check(z.minLength(1), z.maxLength(4_096)),
  waitForHome: z.optional(z.literal(true)),
});

export type ForegroundPendingBirthRequestV1 = z.infer<typeof ForegroundPendingBirthRequestV1Schema>;

export const ForegroundPendingBirthResultV1Schema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('waiting_for_home') }),
  z.strictObject({ kind: z.literal('committed'), sessionCreation: ForegroundSessionCreationSchema }),
  z.strictObject({ kind: z.literal('refused'), error: SessionSpawnLaunchErrorV1Schema }),
]);

export type BirthResult = Readonly<z.infer<typeof ForegroundPendingBirthResultV1Schema>>;

export const ForegroundAgentRuntimeClaimRequestV1Schema = z.strictObject({
  v: z.literal(1),
  attemptId: BoundedIdSchema,
  provisionalSessionId: BoundedIdSchema,
  canonicalSessionId: BoundedIdSchema,
  foregroundPid: z.number().check(z.int(), z.positive()),
  pluginId: BoundedIdSchema,
  agentId: AgentIdV1Schema,
  occurrenceId: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
  sourceCustody: PluginSourceCustodyV1Schema,
  capability: z.string().check(z.minLength(1), z.maxLength(4_096)),
  foregroundSatisfiedProfileSecretRequirementNames:
    z.array(BoundedIdSchema).check(z.maxLength(256)),
  nativeHomeSourceEnvironmentValue:
    z.optional(z.nullable(z.string().check(z.maxLength(32_768)))),
});

export type ForegroundAgentRuntimeClaimRequestV1 =
  z.infer<typeof ForegroundAgentRuntimeClaimRequestV1Schema>;

export const ForegroundAgentRuntimeClaimResponseV1Schema =
  z.discriminatedUnion('ok', [
    z.strictObject({
      ok: z.literal(true),
      environment: z.record(z.string(), z.string()),
      ordinaryNativeHome: z.optional(z.string().check(z.minLength(1))),
      sessionConnectedAccounts: z.optional(AgentSessionConnectedAccountsV1Schema),
      unsetEnvironmentVariableNames: z.array(BoundedIdSchema).check(z.maxLength(256)),
      sensitiveEnvironmentVariableNames: z.array(BoundedIdSchema).check(z.maxLength(256)),
      /** Secret values the daemon wrote outside the environment (runtime-home credentials), for transcript redaction. */
      transcriptSecretValues: z.optional(z.array(z.string().check(z.minLength(1)))),
    }),
    z.strictObject({
      ok: z.literal(false),
      error: z.union([ProviderErrorV1Schema, SessionSpawnLaunchErrorV1Schema]),
      profileSecretRecovery: z.optional(z.strictObject({
        requirementNames: z.array(BoundedIdSchema).check(z.maxLength(256)),
      })),
    }),
  ]);

export type ForegroundAgentRuntimeClaimResponseV1 =
  z.infer<typeof ForegroundAgentRuntimeClaimResponseV1Schema>;

export const ForegroundAgentRuntimeReleaseRequestV1Schema = z.strictObject({
  v: z.literal(1),
  attemptId: BoundedIdSchema,
  sessionId: BoundedIdSchema,
});

export type ForegroundAgentRuntimeReleaseRequestV1 =
  z.infer<typeof ForegroundAgentRuntimeReleaseRequestV1Schema>;

export const ForegroundAgentRuntimeReleaseResponseV1Schema = z.strictObject({
  ok: z.literal(true),
});

export const ForegroundAgentRuntimeSessionOptionsRequestV1Schema = z.strictObject({
  v: z.literal(1),
  attemptId: BoundedIdSchema,
  sessionId: BoundedIdSchema,
  foregroundPid: z.number().check(z.int(), z.positive()),
  input: AgentCliSessionCommandBuildInputV1Schema,
});

export type ForegroundAgentRuntimeSessionOptionsRequestV1 =
  z.infer<typeof ForegroundAgentRuntimeSessionOptionsRequestV1Schema>;

export const ForegroundAgentRuntimeSessionOptionsResponseV1Schema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    options: AgentCliSessionCommandOptionsV1Schema,
  }),
  z.strictObject({
    ok: z.literal(false),
    error: z.union([ProviderErrorV1Schema, SessionSpawnLaunchErrorV1Schema]),
  }),
]);

export type ForegroundAgentRuntimeSessionOptionsResponseV1 =
  z.infer<typeof ForegroundAgentRuntimeSessionOptionsResponseV1Schema>;

export const FOREGROUND_AGENT_RUNTIME_JOIN_PATH = '/agent-runtime/foreground/join';
// A purpose lease lives in the process that activated it. The refresh coordinator
// uses the admitted bindings to activate its own operation when a credential changes.
export const ForegroundJoinConnectedStateSchema = z.strictObject({
  connectedServiceRuntimeTarget: z.optional(z.strictObject({
    materializationKey: z.string().check(z.minLength(1)),
    sessionDirectory: z.string().check(z.minLength(1)),
    connectedServicesBindingsRaw: ConnectedServiceBindingsV2IngressSchema,
    connectedServiceSelectionsEnvRaw: z.optional(z.string()),
  })),
  materializedStateObservationBinding: z.optional(z.strictObject({
    agentId: z.string().check(z.minLength(1)),
    pluginId: z.string().check(z.minLength(1)),
    sourceCustody: PluginSourceCustodyV1Schema,
    nativeHomeRoot: z.string().check(z.minLength(1)),
    entries: z.array(z.strictObject({
      entryPath: z.string().check(z.minLength(1)),
      sourceEntryRoot: z.string().check(z.minLength(1)),
      materializedEntryPath: z.string().check(z.minLength(1)),
    })),
  })),
});

export function foregroundJoinConnectedState(input: Readonly<{
  connectedServiceRuntimeTarget?: import('./foregroundAdmission').ForegroundConnectedServiceRuntimeTarget;
  materializedStateObservationBinding?: import('../connectedServices/materialization/materializer').ConnectedServiceMaterializedStateObservationBinding;
}>): Readonly<{
  connectedServiceRuntimeTarget?: Omit<NonNullable<typeof input.connectedServiceRuntimeTarget>, 'exactPurposeBindingSubjectId'>;
  materializedStateObservationBinding?: NonNullable<typeof input.materializedStateObservationBinding>;
}> {
  const target = input.connectedServiceRuntimeTarget;
  return {
    ...(target ? { connectedServiceRuntimeTarget: {
      materializationKey: target.materializationKey,
      sessionDirectory: target.sessionDirectory,
      connectedServicesBindingsRaw: target.connectedServicesBindingsRaw,
      connectedServiceSelectionsEnvRaw: target.connectedServiceSelectionsEnvRaw,
    } } : {}),
    ...(input.materializedStateObservationBinding ? { materializedStateObservationBinding: input.materializedStateObservationBinding } : {}),
  };
}

export type ForegroundAgentRuntimeJoinRequestV1 = ReturnType<typeof foregroundJoinConnectedState> & Readonly<{
  v: 1;
  accountId: string;
  machineId: string;
  canonicalSessionId: string;
  foregroundPid: number;
  authorityFilePath: string;
  capabilityDigest: string;
  runnerManagedDependencyRetentionV1?: import('@/plugins/runtime/runner/runnerManagedDependencyRetention').RunnerManagedDependencyRetentionV1;
  respawn: import('@/daemon/processSupervision/sessionRunnerRespawnDescriptor').SessionRunnerRespawnDescriptorV1;
  secretReferenceOverlay?: SecretReferenceOverlayV1;
  agentAccountSettings?: import('@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1').AdmittedAgentAccountSettingsV1;
  agentCliLaunch?: import('@/packagedRuntime/managedTools/agentCliLaunchSpec').BoundAgentCliLaunchSpec;
}>;
export const ForegroundAgentRuntimeJoinResponseV1Schema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), error: z.union([ProviderErrorV1Schema, SessionSpawnLaunchErrorV1Schema]) }),
]);
export type ForegroundAgentRuntimeJoinResponseV1 = z.infer<typeof ForegroundAgentRuntimeJoinResponseV1Schema>;

export const FOREGROUND_HOME_CONNECTION_PATH = '/agent-runtime/foreground/home-connection';
export const ForegroundHomeConnectionRequestSchema = z.strictObject({
  accountId: z.string().check(z.minLength(1)),
  machineId: z.string().check(z.minLength(1)),
  waitForHome: z.optional(z.boolean()),
  unresolvedConnection: z.optional(z.nullable(z.number())),
});
export const ForegroundHomeConnectionSchema = z.union([
  z.strictObject({ kind: z.literal('online'), connectedAt: z.nullable(z.number()) }),
  z.strictObject({ kind: z.enum(['waiting', 'refused']) }),
]);
export type ForegroundHomeConnectionRequest = z.infer<typeof ForegroundHomeConnectionRequestSchema>;
export type ForegroundHomeConnection = z.infer<typeof ForegroundHomeConnectionSchema>;
