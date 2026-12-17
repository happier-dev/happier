import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { PLUGIN_ACCOUNT_ADMINISTRATION_ACTION_IDS,
  PluginAccountAdministrationActionInputSchemas as inputs,
  PluginAccountAdministrationActionOutputSchemas as outputs } from '../pluginAccountAdministrationActionFamily.js';
import { PLUGIN_AVAILABILITY_INTENT_READ_ACTION_ID, PLUGIN_PROJECT_SCOPE_SET_ACTION_ID } from '../pluginAccountAdministrationActionIds.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionInputV1Schema,
  PluginAvailabilityIntentReadActionOutputV1Schema } from '../../plugins/availability/actions.js';

function createIntentReadSpec() {
  return {
    id: PLUGIN_AVAILABILITY_INTENT_READ_ACTION_ID,
    returnsContent: 'none',
    title: 'Read an Account plugin intent',
    description: 'Read the selected plugin intent, including the current writable Collection versions and contract digests.',
    approval: { result: 'none' },
    safety: 'safe', sideEffectClass: 'read',
    requiredAuthority: 'account_automation', executionPlacement: 'account', placements: [],
    surfaces: { ui: true, agent: true, mcp: true, cli: true, voice: false, rpc: false },
    cli: { acceptsServerId: true, commands: [] },
    inputHints: { fields: [{ path: 'pluginId', title: 'Plugin', widget: 'text', required: true }] },
    serverTransport: { method: 'POST', path: PluginAvailabilityActionHttpPathsV1[PLUGIN_AVAILABILITY_INTENT_READ_ACTION_ID] },
    inputSchema: PluginAvailabilityIntentReadActionInputV1Schema,
    outputSchema: PluginAvailabilityIntentReadActionOutputV1Schema,
    bindings: { mcpToolName: 'account_plugins_availability_intent_read' },
  } as const satisfies PreNormalizedActionSpec;
}

const titles = {
  'plugins.account.release.select': 'Select a plugin release for your Account',
  'plugins.account.hosting.set': 'Set plugin Account hosting',
  'plugins.account.hosting.remove': 'Disable and remove hosted plugin artifacts',
  'plugins.account.cache.clear': 'Clear downloaded plugin artifacts on this device',
  [PLUGIN_PROJECT_SCOPE_SET_ACTION_ID]: 'Set the Projects that can use a plugin',
};
function createPluginAccountAdministrationActionSpecs() {
  return [...PLUGIN_ACCOUNT_ADMINISTRATION_ACTION_IDS.map((id): PreNormalizedActionSpec => ({
  id, title: titles[id], approval: { result: 'required' },
  ...(id === 'plugins.account.hosting.remove' ? { irreversible: true as const } : {}),
  description: id === PLUGIN_PROJECT_SCOPE_SET_ACTION_ID
    ? 'Set the plugin’s Project scope on your Account. Use null to allow every Project and supply the revision of the intent you are editing.'
    : 'Use the answering app’s Account Availability selector, intent CAS, exact hosted artifact removal and device download cache owners.',
  safety: id === 'plugins.account.hosting.remove' ? 'danger' : 'safe',
  sideEffectClass: id === 'plugins.account.hosting.remove' ? 'danger' : 'write',
  requiredAuthority: 'account_automation', executionPlacement: 'client', placements: [],
  surfaces: { ui: true, agent: true, mcp: true, cli: true, voice: false, rpc: false },
  cli: { acceptsServerId: true, commands: [] },
  bindings: { mcpToolName: id.replaceAll('.', '_') },
  inputSchema: inputs[id], outputSchema: outputs[id],
  inputHints: { fields: [
    { path: 'pluginId', title: 'Plugin', widget: 'text', required: true },
    ...(id === 'plugins.account.release.select' ? [
      { path: 'version', title: 'Exact release version', widget: 'text' as const, required: true },
      { path: 'daemon', title: 'Exact candidate daemon source', widget: 'json' as const, required: false },
    ] : []),
    ...(id === 'plugins.account.hosting.set' ? [{ path: 'enabled', title: 'Enable Account hosting', widget: 'boolean' as const, required: true }] : []),
    ...(id === PLUGIN_PROJECT_SCOPE_SET_ACTION_ID ? [
      { path: 'projectScope', title: 'Project scope (null for all Projects)', widget: 'json' as const, required: true },
      { path: 'expectedRevision', title: 'Current intent revision (null when no intent exists)', widget: 'json' as const, required: true },
    ] : []),
  ] },
  })), createIntentReadSpec()];
}

export const PLUGIN_ACCOUNT_ADMINISTRATION_ACTION_SPECS: ReturnType<typeof createPluginAccountAdministrationActionSpecs> = lazyActionSpecArray(createPluginAccountAdministrationActionSpecs);
