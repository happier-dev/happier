import { ActionExecuteFailureSchema, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1, type PluginContributionIdentityV1,
} from '@happier-dev/protocol/plugins/contribution-identity';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import {
  createStablePluginSettingsModels, type StablePluginSettingsModel,
} from '@happier-dev/protocol/plugins/contributions/ui';
import { resolveAdmittedAgentAccountSettingsV1, type AdmittedAgentAccountSettingsV1,
  type ReadAgentAccountSettingChoicesV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import type { LeveledSettingNearerLayerV1, ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import type { ResolvedSettingsContribution } from '@/plugins/projection/registry/types';

import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { createRequesterSettingsUnavailableFailure } from '@/settings/secrets/savedSecretOperationContext';
import type { AgentPluginAccountSettingsSource } from '@/plugins/runtime/agentPluginSettings';
import { StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readReleasedFlatAgentSettingValueV1 } from '@happier-dev/protocol/account/settings/releasedFlatPluginSettings';

export type ReadAgentPluginAccountSettings = (model: StablePluginSettingsModel) => Promise<
  Readonly<{ values: Readonly<Record<string, JsonValue>> }> | Readonly<{ failure: ActionExecuteFailure }>
>;

export function createUnavailableAgentAccountSettingsFailure(settingsWithheld: boolean): ActionExecuteFailure {
  return createRequesterSettingsUnavailableFailure('requester_account_settings',
    settingsWithheld ? REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 : undefined);
}

export function createUnavailableAgentAccountSettingsContext(
  policyDefaults: ManagedSessionDefaultsContext['policyDefaults'],
  settingsWithheld: boolean,
): ManagedSessionDefaultsContext {
  const failure = ActionExecuteFailureSchema.parse(createUnavailableAgentAccountSettingsFailure(settingsWithheld));
  return { policyDefaults, readFailures: { project: failure, member: failure, group: failure, team: failure, home: failure } };
}

export async function admitAgentAccountSettings(input: Readonly<{
  agent: PluginContributionIdentityV1;
  context: ManagedSessionDefaultsContext | (() => Promise<ManagedSessionDefaultsContext>);
  nearer?: readonly LeveledSettingNearerLayerV1[];
  readPluginAccountSettings?: ReadAgentPluginAccountSettings;
  declarations?: readonly ResolvedSettingsContribution[];
  admissionFailure?: ActionExecuteFailure;
}>): Promise<AdmittedAgentAccountSettingsV1 | undefined> {
  const agentKey = buildQualifiedPluginContributionKey(input.agent);
  const declarations = (input.declarations ?? readCurrentContributionRegistry(input.agent.pluginId).settings ?? [])
    .filter(entry => entry.pluginId === input.agent.pluginId && entry.definition.scope === 'account');
  const eligible = new Set(declarations.flatMap(({ definition }) => {
    if (definition.target.kind !== 'agent' || buildQualifiedPluginContributionKey(
      qualifyPluginContributionReferenceV1(definition.target.agent, input.agent.pluginId),
    ) !== agentKey) return [];
    return definition.fields.filter(field => field.levels?.scope === 'agent').map(field => field.id);
  }));
  if (eligible.size === 0) return undefined;
  const model = createStablePluginSettingsModels({
    pluginId: input.agent.pluginId, contributions: declarations.map(entry => entry.definition),
  }).get('account');
  if (!model) return undefined;

  const fields = model.fields.filter(field => eligible.has(field.id));
  // The chooser only asks for Me if the higher layers leave it open. These fields
  // share one existing plugin Account record under the requester's custody.
  const readPluginAccountSettings: ReadAgentPluginAccountSettings = input.readPluginAccountSettings
    ?? (async () => ({ failure: createRequesterSettingsUnavailableFailure('requester_account_settings') }));
  let member: ReturnType<ReadAgentAccountSettingChoicesV1> | undefined;
  const readMember = () => member ??= readPluginAccountSettings(model).then(record => {
    if ('failure' in record) return { failure: record.failure };
    return { choices: Object.fromEntries(fields.flatMap(field => Object.hasOwn(record.values, field.id)
      ? [[field.qualifiedId, record.values[field.id]!] as const] : [])) };
  });
  const managed = typeof input.context === 'function' ? await input.context() : input.context;
  return resolveAdmittedAgentAccountSettingsV1({ agent: input.agent, fields, managed, nearer: input.nearer,
    compile: compilePluginJsonSchema, readMember, admissionFailure: input.admissionFailure });
}

/** Transpose the existing Account record read into the launch operation, under its requester custody. */
export function createAgentPluginAccountSettingsReader(source: AgentPluginAccountSettingsSource, signal?: AbortSignal): ReadAgentPluginAccountSettings {
  return async (model): ReturnType<ReadAgentPluginAccountSettings> => {
    const { recordAdapter } = source;
    const access = await recordAdapter.bindOperation({ signal });
    const read = await access.readRecord(model, { signal, reuseHeld: true });
    if (read.status === 'unavailable') {
      return { failure: { ok: false, errorCode: 'target_unavailable', error: 'plugin_settings_persistence_unavailable',
        effectAttempted: false, failureCause: { phase: 'session.agent_account_settings', errorClass: 'Error',
          errorCode: read.error?.code ?? 'plugin_settings_persistence_unavailable', httpStatus: null } } };
    }
    const values = read.status === 'present' ? read.values : {};
    const raw = source.readReleasedAccountSettings();
    const missing = raw ? model.fields.filter(field => field.descriptor.levels && !Object.hasOwn(values, field.id)) : [];
    if (!missing.length) return { values };
    const { ACCOUNT_SETTING_ARTIFACTS } = await import('@happier-dev/protocol/account/settings/accountSettings');
    const released = missing.flatMap(field => {
      const value = readReleasedFlatAgentSettingValueV1({ pluginId: model.identity.pluginId, target: field.descriptor.target,
        localId: field.id, hostDefaults: ACCOUNT_SETTING_ARTIFACTS.defaults, settings: raw, defaultValue: field.descriptor.default });
      const parsed = StrictJsonValueSchema.safeParse(value);
      return parsed.success ? [[field.id, parsed.data] as const] : [];
    });
    signal?.throwIfAborted();
    return { values: { ...values, ...Object.fromEntries(released) } };
  };
}
