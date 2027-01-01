import { SessionDirectoryIntentKindV1Schema, SessionDirectoryPathIntentV1Schema } from '../creation/sessionDirectoryIntentV1.js';
import { SessionInitialAccessDraftV1Schema } from '../access/sessionInitialAccessDraftV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

import { NonBlankOpaqueIdentifierSchema } from '../../strings/opaqueIdentifier.js';
import { AgentSessionProviderEnvironmentV1Schema, AgentSessionProviderResumeV1Schema } from '../../runtime/agentSessionConfigurationV1.js';

import { RuntimeDescriptorV1Schema } from '../metadata/runtimeDescriptorV1.js';
import { SessionModelSelectionSchema } from '../../providers/selection/v2.js';
import { MultiProviderPoolIdV1Schema } from '../../connect/multiProviderPoolV1.js';
import {
  ConnectedServiceBindingsV2IngressSchema,
} from '../../connect/connectedServiceBindings.js';
import { SessionAuthoringContinuedSessionV1Schema } from './continuedSessionV1.js';
import { defineSessionAuthoringFields } from './fieldDefinition.js';
import { AutomationTriggerDefinitionSchema } from '../../automations/automationTriggerDefinition.js';
import {
  SessionAuthoringCheckoutCreationDraftV1Schema,
} from './creationFieldsV1.js';
import { SessionExecutionTargetV1Schema } from '../creation/sessionExecutionTargetV1.js';
import { MachinePoolSelectionOriginV1Schema } from '../../machines/pools/v1.js';
import { SessionOrganizationPlacementV1Schema } from '../creation/sessionSpawnNewResultV1.js';
import { RunnerArtifactTargetSchema } from '../../ephemeralRunner/runnerArtifact.js';
import { RunnerActivationCreateRequestV1Schema } from '../../ephemeralRunner/activation.js';
import { TemporaryComputerWorkspaceV1Schema } from './temporaryComputerWorkspaceV1.js';
import { SessionInitialTriggerV1Schema } from '../../workflows/triggers/workflowTriggerActionsV1.js';
import { SessionAuthoringSelectionFieldsV1 } from './selectionFieldsV1.js';
import { SessionDraftStartAsV1Schema } from './authoredAgentChoiceV1.js';
import { SessionIdentityAdditionsV1Schema } from '../identity/sessionBotV1.js';
import { SessionPromptStackV1Schema } from '../context/sessionContextV1.js';
import { SessionPlacementSelectionV1Schema } from '../creation/sessionPlacementSelectionV1.js';
import { LeveledSettingChoicesV1Schema } from '../../teams/leveledSettingChoicesV1.js';

type SessionAuthoringJsonPrimitive = null | string | number | boolean;
export interface SessionAuthoringJsonObject {
  readonly [key: string]: SessionAuthoringJsonValue;
}
export type SessionAuthoringJsonArray = ReadonlyArray<SessionAuthoringJsonValue>;
export type SessionAuthoringJsonValue =
  | SessionAuthoringJsonPrimitive
  | SessionAuthoringJsonArray
  | SessionAuthoringJsonObject;

const SessionAuthoringJsonValueSchema: z.ZodMiniType<SessionAuthoringJsonValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.string(),
    z.number(),
    z.boolean(),
    z.array(SessionAuthoringJsonValueSchema),
    z.record(z.string(), SessionAuthoringJsonValueSchema),
  ]),
);

export const SyncedSessionAuthoringTerminalV1Schema = z.strictObject({
  mode: z.optional(z.enum(['integrated', 'plain', 'tmux', 'windows_terminal', 'windows_console'])),
  tmux: z.optional(z.strictObject({
    sessionName: z.optional(z.string()),
    isolated: z.optional(z.boolean()),
  })),
});

export const SyncedSessionAuthoringConnectedServicesV1Schema = ConnectedServiceBindingsV2IngressSchema;

export const SessionAuthoringAutomationTriggerDraftV1Schema = z.strictObject({
  clientId: z.string().check(z.trim(), z.minLength(1)),
  kind: z.enum(['schedule', 'pluginEvent', 'sessionLifecycle']),
  persisted: z.null(),
  enabled: z.boolean(),
  definition: z.nullable(AutomationTriggerDefinitionSchema),
}).check(z.superRefine((trigger, context) => {
  if (trigger.definition !== null && trigger.definition.kind !== trigger.kind) {
    context.addIssue({
      code: "custom",
      path: ['definition', 'kind'],
      message: 'Automation trigger row kind must match its definition',
    });
  }
}));

export const SessionAuthoringAutomationV1Schema = z.strictObject({
  enabled: z.boolean(),
  name: z.string(),
  description: z.string(),
  triggers: z.array(SessionAuthoringAutomationTriggerDraftV1Schema),
}).check(z.superRefine((automation, context) => {
  const clientIds = new Set<string>();
  automation.triggers.forEach((trigger, index) => {
    if (clientIds.has(trigger.clientId)) {
      context.addIssue({
        code: "custom",
        path: ['triggers', index, 'clientId'],
        message: 'Automation trigger client identities must be unique',
      });
    }
    clientIds.add(trigger.clientId);
  });
}));

/** Authoring intent; parsing a temporary target does not authorize headless activation. */
export const SessionAuthoringExecutionTargetV2Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('machine'),
    target: SessionExecutionTargetV1Schema,
    selectionOrigin: z.optional(MachinePoolSelectionOriginV1Schema),
  }),
  z.strictObject({
    kind: z.literal('temporary_computer'),
    serverId: SessionExecutionTargetV1Schema.shape.serverId,
    artifactTarget: RunnerArtifactTargetSchema,
    workspace: TemporaryComputerWorkspaceV1Schema,
    /**
     * Optional absolute package expiry, in epoch milliseconds.
     *
     * Absent means Never, which is the product default: an unclaimed package
     * stays valid until it connects or the creator cancels. It is deliberately
     * an absolute instant chosen once by the author, not a duration — a TTL
     * would need something to keep counting it down, and nothing in this lane
     * owns a timer. The activation service enforces it before materialization.
     */
    packageExpiresAt: z.optional(z.number().check(z.int(), z.positive(), z.int())),
  }),
]));
export type SessionAuthoringExecutionTargetV2 = z.infer<typeof SessionAuthoringExecutionTargetV2Schema>;

/** Synchronized display/recovery reference only; the activation service owns lifecycle and authority. */
export const TemporaryComputerActivationRefV1Schema = z.strictObject({
  v: z.literal(1),
  activationId: RunnerActivationCreateRequestV1Schema.shape.activationId,
  createdOnDeviceLabel: z.string().check(z.trim(), z.minLength(1)),
});
export type TemporaryComputerActivationRefV1 = z.infer<typeof TemporaryComputerActivationRefV1Schema>;

const ALL_AUTHORING_CONTEXTS = [
  'newSession',
  'liveSession',
  'automationNewSession',
  'automationExistingSession',
] as const;


const TEMPLATE_CONTEXTS = [
  'newSession',
  'automationNewSession',
  'automationExistingSession',
] as const;

const LIVE_ONLY_CONTEXTS = [
  'liveSession',
] as const;

export const SESSION_AUTHORING_FIELD_CATALOG = defineSessionAuthoringFields({
  sessionName: {
    schema: z.optional(z.nullable(z.string())),
    description: 'Authored title for a new Session; an empty title leaves naming automatic.',
    storageClass: 'template', draftStorage: 'sync', contexts: ['newSession'],
    defaultSurface: 'hidden', defaultEditabilityByContext: { newSession: 'editable' },
  },
  initialSessionFacts: {
    schema: z.optional(z.nullable(z.lazy(() => SessionIdentityAdditionsV1Schema))),
    description: 'Creation identity facts retained with the ordinary new-Session draft.',
    storageClass: 'template', draftStorage: 'sync', contexts: ['newSession'],
    defaultSurface: 'hidden', defaultEditabilityByContext: { newSession: 'inherited' },
  },
  continuedSession: {
    schema: z.optional(z.nullable(SessionAuthoringContinuedSessionV1Schema)),
    description: 'The Session this new Session continues, and the waiting messages of it that the draft holds.',
    storageClass: 'template', draftStorage: 'sync', contexts: ['newSession'],
    defaultSurface: 'hidden', defaultEditabilityByContext: { newSession: 'inherited' },
  },
  memoryEnabled: {
    schema: z.optional(z.nullable(z.boolean())),
    description: 'Explicit creation-time Session memory choice; omission keeps the creation default.',
    storageClass: 'template', draftStorage: 'sync', contexts: ['newSession'],
    defaultSurface: 'hidden', defaultEditabilityByContext: { newSession: 'editable' },
  },
  startSettings: {
    schema: z.optional(LeveledSettingChoicesV1Schema),
    description: 'Choices explicitly authored for this Session start.',
    storageClass: 'template', draftStorage: 'sync', contexts: ['newSession'],
    defaultSurface: 'hidden', defaultEditabilityByContext: { newSession: 'editable' },
  },
  promptStack: {
    schema: z.optional(z.nullable(z.lazy(() => SessionPromptStackV1Schema))),
    description: 'Qualified Session context references retained before creation.',
    storageClass: 'template', draftStorage: 'sync', contexts: ['newSession'],
    defaultSurface: 'hidden', defaultEditabilityByContext: { newSession: 'editable' },
  },
  initialTriggers: {
    schema: z.optional(z.array(z.lazy(() => SessionInitialTriggerV1Schema))),
    description: 'Session-scoped triggers admitted atomically with a newly authored Session.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession'],
    defaultSurface: 'chip',
    defaultEditabilityByContext: { newSession: 'editable' },
    default: [],
  },
  targetType: {
    schema: z.enum(['new_session', 'existing_session']),
    description: 'Whether authored intent launches a new session or targets an existing session.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: [...TEMPLATE_CONTEXTS],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: {
      newSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'inherited',
    },
  },
  executionTarget: {
    schema: z.nullable(SessionAuthoringExecutionTargetV2Schema),
    description: 'Exact server-qualified execution target and optional selection provenance for a not-yet-created session.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession', 'automationNewSession', 'automationExistingSession'],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: {
      newSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'inherited',
    },
    default: null,
  },
  isolationOverride: {
    schema: z.optional(z.literal('directly')),
    description: 'Explicit one-Session Directly choice; trusted interactive admission decides whether it is allowed.',
    storageClass: 'derived',
    draftStorage: 'composer',
    contexts: ['newSession'],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: { newSession: 'editable' },
  },
  sessionPlacement: {
    schema: lazyZodSchema(() => z.optional(SessionPlacementSelectionV1Schema)),
    description: 'Explicit Session placement with Project files intent; absent follows the selected Machine policy or preset default.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession', 'automationNewSession'],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: { newSession: 'editable', automationNewSession: 'editable' },
  },
  temporaryComputerActivationRef: {
    schema: z.optional(z.nullable(TemporaryComputerActivationRefV1Schema)),
    description: 'Non-authoritative reference to a pending Temporary computer activation; private launch custody stays on its creating device.',
    storageClass: 'derived',
    draftStorage: 'sync',
    contexts: ['newSession'],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: { newSession: 'inherited' },
    default: null,
  },
  directory: {
    schema: z.string().check(z.trim(), z.minLength(1)),
    draftSchema: SessionDirectoryPathIntentV1Schema,
    description: 'Primary working directory for the authored session.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: [...TEMPLATE_CONTEXTS],
    defaultSurface: 'section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'inherited',
    },
  },
  directoryKind: {
    // Keep the remembered path independently of the current directory choice.
    // Older drafts without a kind use the remembered path.
    schema: z.optional(z.nullable(SessionDirectoryIntentKindV1Schema)),
    description: 'Whether the new session uses the directory above or no folder (a private folder kept by the machine).',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession'],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: { newSession: 'editable' },
    default: null,
  },
  checkoutCreationDraft: {
    schema: z.nullable(SessionAuthoringCheckoutCreationDraftV1Schema),
    description: 'Worktree creation draft persisted in authoring state before session creation.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: [...TEMPLATE_CONTEXTS],
    defaultSurface: 'chip+section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'hidden',
    },
    default: null,
  },
  access: {
    schema: z.optional(z.nullable(SessionInitialAccessDraftV1Schema)),
    description: 'Initial named Session access applied only during fresh creation.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession'],
    defaultSurface: 'chip+section',
    defaultEditabilityByContext: { newSession: 'editable' },
  },
  primaryTeamId: {
    schema: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1)))),
    description: 'Home-local Team context applied only during fresh Session creation.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession'],
    defaultSurface: 'chip+section',
    defaultEditabilityByContext: { newSession: 'editable' },
  },
  organizationPlacement: {
    schema: SessionOrganizationPlacementV1Schema,
    description: 'Creation-time Account folder and tag placement for a new session.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession', 'automationNewSession'],
    defaultSurface: 'chip+section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      automationNewSession: 'editable',
    },
    default: { folderId: null, tagIds: [] },
  },
  prompt: {
    schema: z.string(),
    description: 'Primary prompt/body authored for the session or automation.',
    storageClass: 'template',
    draftStorage: 'composer',
    contexts: [...TEMPLATE_CONTEXTS, ...LIVE_ONLY_CONTEXTS],
    defaultSurface: 'section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'editable',
    },
    default: '',
  },
  displayText: {
    schema: z.string(),
    description: 'Display-safe prompt text when the rendered message differs from raw prompt input.',
    storageClass: 'derived',
    draftStorage: 'exclude',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'editable',
    },
    default: '',
  },
  agentTarget: {
    schema: SessionAuthoringSelectionFieldsV1.agentTarget,
    description: 'Canonical executable Agent contribution selected for the authored session.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'chip',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'inherited',
    },
    default: null,
  },
  transcriptStorage: {
    schema: SessionAuthoringSelectionFieldsV1.transcriptStorage,
    description: 'Requested transcript storage mode for the authored session.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'inherited',
    },
    default: null,
  },
  approvalProfileId: {
    schema: z.optional(SessionAuthoringSelectionFieldsV1.approvalProfileId),
    description: 'Reusable Action approval profile reference; null detaches the profile.',
    storageClass: 'template', draftStorage: 'sync', contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: { newSession: 'editable', liveSession: 'editable', automationNewSession: 'editable', automationExistingSession: 'inherited' },
  },
  projectContext: {
    schema: z.optional(SessionAuthoringSelectionFieldsV1.projectContext),
    description: 'Exact selected Project and linked Source used for new Session defaults.',
    storageClass: 'template', draftStorage: 'sync', contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: { newSession: 'editable', liveSession: 'inherited', automationNewSession: 'editable', automationExistingSession: 'inherited' },
  },
  startAs: {
    schema: z.optional(z.nullable(z.lazy(() => SessionDraftStartAsV1Schema))),
    description: 'Role or Crew selected as the starting identity of the new Session.',
    storageClass: 'template', draftStorage: 'sync', contexts: ['newSession'],
    defaultSurface: 'hidden', defaultEditabilityByContext: { newSession: 'editable' },
  },
  profileId: {
    schema: SessionAuthoringSelectionFieldsV1.profileId,
    description: 'Selected profile id to apply when the authored session starts.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'chip',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'inherited',
    },
    default: null,
  },
  environmentVariables: {
    schema: z.nullable(z.record(z.string(), z.string())),
    description: 'Explicit environment-variable overrides applied to the authored session.',
    storageClass: 'template',
    draftStorage: 'exclude',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'hidden',
    },
    default: null,
  },
  providerEnvironment: {
    schema: z.optional(AgentSessionProviderEnvironmentV1Schema),
    description: 'Plugin-owned environment selected for a fresh vendor-hosted Session.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession'],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: { newSession: 'editable' },
  },
  providerSessionResume: {
    schema: z.optional(AgentSessionProviderResumeV1Schema),
    description: 'Retained vendor conversation selected for continuation.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession'],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: { newSession: 'editable' },
  },
  resumeSessionId: {
    schema: z.nullable(NonBlankOpaqueIdentifierSchema),
    description: 'Requested resume session id when session start should attach/reuse an existing runner. The Agent minted it, so it is stored and replayed byte for byte.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession', 'automationNewSession'],
    defaultSurface: 'chip',
    defaultEditabilityByContext: {
      newSession: 'editable',
      automationNewSession: 'editable',
    },
    default: null,
  },
  permissionMode: {
    schema: SessionAuthoringSelectionFieldsV1.permissionMode,
    description: 'Selected permission mode persisted as authored session intent.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'chip',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'editable',
    },
    default: null,
  },
  permissionModeUpdatedAt: {
    schema: z.nullable(z.number().check(z.int())),
    description: 'Timestamp for the last permission-mode change authored into the session configuration.',
    storageClass: 'derived',
    draftStorage: 'exclude',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'editable',
    },
    default: null,
  },
  allowedTools: {
    schema: SessionAuthoringSelectionFieldsV1.allowedTools,
    description: 'Tool rules that seed the Session permission allowlist.',
    storageClass: 'template', draftStorage: 'sync', contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'section',
    defaultEditabilityByContext: { newSession: 'editable', liveSession: 'hidden',
      automationNewSession: 'editable', automationExistingSession: 'hidden' },
  },
  unlistedTools: {
    schema: SessionAuthoringSelectionFieldsV1.unlistedTools,
    description: 'Ask for unlisted tools by default, or deny them without a prompt.',
    storageClass: 'template', draftStorage: 'sync', contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'section',
    defaultEditabilityByContext: { newSession: 'editable', liveSession: 'hidden',
      automationNewSession: 'editable', automationExistingSession: 'hidden' },
  },
  modelSelection: {
    schema: z._default(z.nullable(SessionModelSelectionSchema), null),
    description: 'Explicit target-bound model selection; null means the agent default/automatic model.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'chip',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'editable',
    },
    default: null,
  },
  modelId: {
    schema: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1)))),
    description: 'Read-only compatibility field for legacy authored model ids. New writers use modelSelection.',
    storageClass: 'derived',
    draftStorage: 'exclude',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: {
      newSession: 'hidden',
      liveSession: 'hidden',
      automationNewSession: 'hidden',
      automationExistingSession: 'hidden',
    },
  },
  modelUpdatedAt: {
    schema: z.optional(z.nullable(z.number().check(z.int()))),
    description: 'Read-only compatibility timestamp for legacy authored model ids.',
    storageClass: 'derived',
    draftStorage: 'exclude',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: {
      newSession: 'hidden',
      liveSession: 'hidden',
      automationNewSession: 'hidden',
      automationExistingSession: 'hidden',
    },
  },
  capabilitySelection: {
    schema: SessionAuthoringSelectionFieldsV1.capabilitySelection,
    description: 'Skill and MCP selection authored for the session.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'inherited',
    },
    default: null,
  },
  connectedServices: {
    schema: z.nullable(SessionAuthoringJsonValueSchema),
    description: 'Connected-services binding payload authored for the session runtime.',
    storageClass: 'template',
    draftStorage: 'sync',
    draftSchema: z.nullable(SyncedSessionAuthoringConnectedServicesV1Schema),
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'inherited',
    },
    default: null,
  },
  multiProviderPoolId: {
    schema: lazyZodSchema(() => z.optional(z.nullable(MultiProviderPoolIdV1Schema))),
    description: 'Saved pool for this Session. Omission follows admission defaults; null opts out.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession'],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: { newSession: 'editable' },
  },
  terminal: {
    schema: SessionAuthoringSelectionFieldsV1.terminal,
    description: 'Terminal/runtime attach preferences authored for the session.',
    storageClass: 'template',
    draftStorage: 'sync',
    draftSchema: z.nullable(SyncedSessionAuthoringTerminalV1Schema),
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'inherited',
    },
    default: null,
  },
  windowsRemoteSessionLaunchMode: {
    schema: SessionAuthoringSelectionFieldsV1.windowsRemoteSessionLaunchMode,
    description: 'Windows remote-session launch mode for authored sessions on Windows.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession', 'automationNewSession'],
    defaultSurface: 'section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      automationNewSession: 'editable',
    },
    default: null,
  },
  windowsRemoteSessionConsole: {
    schema: SessionAuthoringSelectionFieldsV1.windowsRemoteSessionConsole,
    description: 'Windows console visibility setting for authored sessions.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession', 'automationNewSession'],
    defaultSurface: 'section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      automationNewSession: 'editable',
    },
    default: null,
  },
  windowsTerminalWindowName: {
    schema: SessionAuthoringSelectionFieldsV1.windowsTerminalWindowName,
    description: 'Windows Terminal named window target for authored Windows remote sessions.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession', 'automationNewSession'],
    defaultSurface: 'section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      automationNewSession: 'editable',
    },
    default: null,
  },
  runtimeDescriptorV1: {
    schema: z.nullable(RuntimeDescriptorV1Schema),
    description: 'Opaque Agent-owned runtime selection bound to the selected Agent.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'inherited',
    },
    default: null,
  },
  acpSessionModeId: {
    schema: SessionAuthoringSelectionFieldsV1.acpSessionModeId,
    description: 'Selected ACP session mode id for providers/runtime kinds that expose session modes.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'chip',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'hidden',
    },
    default: null,
  },
  sessionConfigOptionOverrides: {
    schema: SessionAuthoringSelectionFieldsV1.sessionConfigOptionOverrides,
    description: 'Structured session configuration-option overrides authored for the session runtime.',
    storageClass: 'template',
    draftStorage: 'exclude',
    contexts: [...ALL_AUTHORING_CONTEXTS],
    defaultSurface: 'section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      liveSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'hidden',
    },
    default: null,
  },
  existingSessionId: {
    schema: z.nullable(z.string().check(z.trim(), z.minLength(1))),
    description: 'Bound existing-session target id for existing-session automations and related authoring contexts.',
    storageClass: 'inheritedOnly',
    draftStorage: 'exclude',
    contexts: ['automationExistingSession'],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: {
      automationExistingSession: 'inherited',
    },
    default: null,
  },
  sessionEncryptionMode: {
    schema: z.nullable(z.enum(['e2ee', 'plain'])),
    description: 'Storage-encryption mode for authored existing-session automation targets.',
    storageClass: 'inheritedOnly',
    draftStorage: 'exclude',
    contexts: ['automationExistingSession'],
    defaultSurface: 'section',
    defaultEditabilityByContext: {
      automationExistingSession: 'inherited',
    },
    default: null,
  },
  sessionEncryptionKeyBase64: {
    schema: z.nullable(z.string().check(z.trim(), z.minLength(1))),
    description: 'Optional data key required to re-open encrypted existing-session targets.',
    storageClass: 'inheritedOnly',
    draftStorage: 'exclude',
    contexts: ['automationExistingSession'],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: {
      automationExistingSession: 'hidden',
    },
    default: null,
  },
  sessionEncryptionVariant: {
    schema: z.nullable(z.literal('dataKey')),
    description: 'Encryption key variant for existing-session automation targets.',
    storageClass: 'inheritedOnly',
    draftStorage: 'exclude',
    contexts: ['automationExistingSession'],
    defaultSurface: 'hidden',
    defaultEditabilityByContext: {
      automationExistingSession: 'hidden',
    },
    default: null,
  },
  automation: {
    schema: z.nullable(SessionAuthoringAutomationV1Schema),
    description: 'Inline automation metadata attached to the current authored session intent.',
    storageClass: 'template',
    draftStorage: 'sync',
    contexts: ['newSession', 'automationNewSession', 'automationExistingSession'],
    defaultSurface: 'section',
    defaultEditabilityByContext: {
      newSession: 'editable',
      automationNewSession: 'editable',
      automationExistingSession: 'editable',
    },
    default: null,
  },
});
