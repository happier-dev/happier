import type { z } from '../../zodRuntimePolicy.js';
import type { SessionBotV1 } from '../identity/sessionBotV1.js';
import type { SessionBotFaceV1 } from '../identity/sessionBotFaceV1.js';
import type { TranscriptToolCalls } from '../metadata/transcriptToolCalls.js';
import type { BotTemplateDraftRefV1Schema } from '../../bots/templates/botTemplateV1.js';

import type { ModelOverrideV1 } from '../metadata/metadataOverridesV1.js';
import type { SessionRoleConfigurationV1 } from '../../prompts/roles/sessionRolesSnapshot.js';
import type { AdmittedSessionContextIntentV1 } from '../context/sessionContextV1.js';
import type { SessionVoicePreferenceV1 } from '../instructions/sessionVoicePreferenceV1.js';
import type { SessionModelSelectionIntentV1 } from '../../providers/selection/v1.js';
import type { RuntimeDescriptorV1 } from '../metadata/runtimeDescriptorV1.js';
import type { SessionPermissionMode } from '../metadata/sessionPermissionModes.js';
import type { SessionWorkStateV1 } from '../work/state/sessionWorkStateV1.js';
import type { SessionStatusProgressV1 } from '../work/state/sessionWorkStatePrimary.js';
import type { ExternalSessionAttentionV1 } from '../external/linkedSessionMetadata.js';
import type { ExternalAgentObservationSnapshotV1 } from '../external/externalAgentObservationV1.js';
import type { ExternalSessionOperationStateV1 } from '../external/operationV1.js';
import type { SESSION_STATE_FIELD_CLASSES, SESSION_STATE_FIELD_IDS } from './_constants.js';
import type { SessionStateCapabilitiesV1Schema } from './capabilitySchema.js';
import type { SessionUsageLimitRecoveryV1 } from './valueSchemas/usageLimitRecovery.js';
import type { SessionRunnerRuntimeStateV1 } from '../control/sessionRunnerRuntimeV1.js';
import type { SessionRuntimeActivitySnapshot } from '../runtime/activity/sessionRuntimeActivity.js';
import type { SessionTurnProgressV1 } from './valueSchemas/turnProgress.js';
import type { BotTemplateInstance } from '../../bots/templates/templateInstanceV1.js';

export type SessionStateFieldId = (typeof SESSION_STATE_FIELD_IDS)[number];
export type SessionStateFieldClass = (typeof SESSION_STATE_FIELD_CLASSES)[number];
export type SessionStateFieldDeliveryClassV1 =
  | 'durable_required'
  | 'durable_best_effort'
  | 'ephemeral_drop_ok';

export type AcpSessionModeIntentV1 = Readonly<{
  v: 1;
  modeId: string | null;
  updatedAt: number;
  /** The Mode that Plan replaced without the person choosing Plan. Leaving that Plan restores it. */
  resumeModeId?: string;
}>;

export type AcpConfigOptionIntentV1 = Readonly<{
  v: 1;
  configId: string;
  value: string | number | boolean | null;
  updatedAt: number;
}>;

export type PermissionModeIntentV1 = Readonly<{
  v: 1;
  permissionMode: SessionPermissionMode;
  updatedAt: number;
}>;

/** Raw bounded input at the generic state boundary; normalize only once the agent target is known. */
export type SessionModelSelectionIntentReadCompatV1 = SessionModelSelectionIntentV1 | ModelOverrideV1;


export type ReadStateV1 = Readonly<{
  v: 1;
  sessionSeq: number;
  pendingActivityAt: number;
  updatedAt: number;
}>;

export interface SessionStateFieldRegistry {
  'identity.runtimeDescriptor': { value: RuntimeDescriptorV1 };
  'identity.providerSessionId': { value: string };
  'intent.model': { value: SessionModelSelectionIntentReadCompatV1 };
  'intent.role': { value: string };
  'intent.sessionRoles': { value: SessionRoleConfigurationV1 };
  'intent.memoryEnabled': { value: boolean };
  'intent.workCapacityLimit': { value: number | null };
  'intent.approvalProfileId': { value: string | null };
  'intent.voicePreference': { value: SessionVoicePreferenceV1 | null };
  'intent.templateDraftRef': { value: z.infer<typeof BotTemplateDraftRefV1Schema> | null };
  'intent.templateInstance': { value: BotTemplateInstance | null };
  'intent.context': { value: AdmittedSessionContextIntentV1 };
  'intent.permissionMode': { value: PermissionModeIntentV1 };
  'intent.acpSessionMode': { value: AcpSessionModeIntentV1 };
  'intent.acpConfigOption': { value: AcpConfigOptionIntentV1 };
  'display.title': { value: string };
  'display.statusReason': { value: string | null };
  'display.statusProgress': { value: SessionStatusProgressV1 | null };
  'display.bot': { value: SessionBotV1 | null };
  'display.botFace': { value: SessionBotFaceV1 | null };
  'runtime.workState': { value: SessionWorkStateV1 };
  'runtime.turnProgress': { value: SessionTurnProgressV1 };
  'runtime.activity': { value: SessionRuntimeActivitySnapshot };
  'runtime.externalAgent': { value: ExternalAgentObservationSnapshotV1 };
  'runtime.externalSessionOperation': { value: ExternalSessionOperationStateV1 };
  'runtime.usageLimitRecovery': { value: SessionUsageLimitRecoveryV1 };
  'runtime.sessionRunner': { value: SessionRunnerRuntimeStateV1 };
  'view.readState': { value: ReadStateV1 };
  'view.attention': { value: ExternalSessionAttentionV1 };
  'view.transcriptToolCalls': { value: TranscriptToolCalls | null };
}

export type SessionStateFieldValue<F extends SessionStateFieldId> =
  SessionStateFieldRegistry[F]['value'];

export type SessionStateCapabilitiesV1 = z.infer<typeof SessionStateCapabilitiesV1Schema>;
export type SessionStateFieldCapabilityV1 =
  NonNullable<NonNullable<SessionStateCapabilitiesV1['display']>['title']>;
