import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { BackendTargetKeyV2InputSchema, normalizeBackendTargetKeyV2Input } from '../../backends/targets/backendTargetRefV2.js';
import { qualifiedPurposeKey, QualifiedConnectedAccountPurposeBindingTargetV1Schema } from '../../connect/connectedAccountPurposeBindings.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../../connect/connectedAccountPurposes.js';
import { TeamResourceBrokeredConnectedServiceSelectionV2Schema } from '../../connect/connectedServiceBindings.js';
import { SessionModelSelectionSchema } from '../../providers/selection/schemas.js';
import { AgentSessionConfigurationSnapshotV1Schema } from '../../runtime/agentSessionConfigurationV1.js';
import { LaunchProfilePlacementPreferenceV1Schema } from '../../profiles/launchPreferencesV1.js';
import { SessionAuthoringSelectionFieldsV1 } from '../authoring/selectionFieldsV1.js';
import { LeveledSettingChoicesV1Schema } from '../../teams/leveledSettingChoicesV1.js';
import { SESSION_PERMISSION_MODES } from '../metadata/sessionPermissionModes.js';

const SetupModelSelectionV1Schema = lazyZodSchema(() => z.pipe(z.transform<z.input<typeof SessionModelSelectionSchema>, unknown>((raw: unknown) => {
  if (!raw || typeof raw !== 'object' || !('ref' in raw) || !raw.ref || typeof raw.ref !== 'object') return raw;
  return {
    ...raw,
    ref: { ...raw.ref, agentTargetKey: normalizeBackendTargetKeyV2Input(Reflect.get(raw.ref, 'agentTargetKey')) },
  };
}), SessionModelSelectionSchema));

const SessionSetupConnectedAccountChoiceV1Schema = lazyZodSchema(() => z.strictObject({
  purpose: QualifiedConnectedAccountPurposeV1Schema,
  choice: z.discriminatedUnion('account', [
    z.strictObject({ account: z.literal('own') }),
    z.strictObject({
      account: z.literal('team'),
      resourceId: TeamResourceBrokeredConnectedServiceSelectionV2Schema.shape.resourceId,
      deliveryMode: z.optional(z.enum(['brokered', 'direct'])),
    }),
    z.strictObject({ account: z.literal('personal'), target: QualifiedConnectedAccountPurposeBindingTargetV1Schema }),
  ]),
}));

/** Sparse, portable launch choices shared by Session presets and Custom agents. */
export const SessionSetupBodyV1Schema = lazyZodSchema(() => z.strictObject({
  preferredAgentTargetKey: z.optional(BackendTargetKeyV2InputSchema),
  preferredModelSelection: z.optional(z.nullable(SetupModelSelectionV1Schema)),
  configuration: z.optional(z.nullable(AgentSessionConfigurationSnapshotV1Schema)),
  defaultPermissionModeByTargetKey: z._default(z.record(BackendTargetKeyV2InputSchema, z.enum(SESSION_PERMISSION_MODES)), {}),
  defaultPersistenceModeByTargetKey: z._default(z.record(BackendTargetKeyV2InputSchema, z.enum(['persisted', 'direct'])), {}),
  approvalProfileId: z.optional(SessionAuthoringSelectionFieldsV1.approvalProfileId),
  capabilitySelection: z.optional(SessionAuthoringSelectionFieldsV1.capabilitySelection),
  settings: z.optional(LeveledSettingChoicesV1Schema),
  connectedAccounts: z.optional(z.nullable(z.array(SessionSetupConnectedAccountChoiceV1Schema))),
  placement: z.optional(z.nullable(LaunchProfilePlacementPreferenceV1Schema)),
}).check(z.superRefine((setup, context) => {
  if (setup.preferredAgentTargetKey !== undefined && setup.preferredModelSelection
    && setup.preferredAgentTargetKey !== setup.preferredModelSelection.ref.agentTargetKey) {
    context.addIssue({ code: 'custom', path: ['preferredModelSelection', 'ref', 'agentTargetKey'],
      message: 'Preferred model selection must target the preferred agent' });
  }
  const seen = new Set<string>();
  for (const [index, entry] of (setup.connectedAccounts ?? []).entries()) {
    const key = qualifiedPurposeKey(entry.purpose);
    if (seen.has(key)) context.addIssue({ code: 'custom', path: ['connectedAccounts', index, 'purpose'],
      message: 'A qualified connected-account purpose may have only one choice' });
    seen.add(key);
  }
})));
export type SessionSetupBodyV1 = z.infer<typeof SessionSetupBodyV1Schema>;

export const SessionStartsAsRoleV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('role'), roleId: z.string().check(z.trim(), z.minLength(1)),
}));

export const SessionStartsAsCrewV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('crew'), crewId: z.string().check(z.trim(), z.minLength(1)),
}));

export const SessionPresetStartsAsV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  SessionStartsAsRoleV1Schema,
  SessionStartsAsCrewV1Schema,
]));
