import { definePlugin } from '@happier-dev/plugin-sdk';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import type { AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';
import { CLAWPATCH_COUNT_ACTION, countClawpatchReview } from './agent/reviews/countAction.js';
import { AGENT_DEFINITION } from './agent/definition.js';
import { CLAWPATCH_RUNNER_AGENTS, createClawpatchExecutionRunFactory } from './agent/reviews/execution.js';
import { CLAWPATCH_MANAGED_DEPENDENCY } from './agent/reviews/run.js';
import { reviewPresentationResource } from './ui/reviewPresentation.js';

function optionText(name: string, fallback: string) {
  return { key: `bundledPlugins.reviewSlices.text.${name}`, fallback };
}

const createRuntime: AgentRuntimeFactory = () => Object.freeze({ executionRuns: createClawpatchExecutionRunFactory() });

const reviewOptionsSchema = { type: 'object', additionalProperties: false, properties: {
      mode: { type: 'string', title: 'Kind of Hunt', enum: ['default', 'deslopify'] },
      provider: { type: 'string', title: 'Native provider' },
      model: { type: 'string', title: 'Model' },
      jobs: { type: 'integer', minimum: 1, title: 'Parallel slices' },
      folder: { type: 'string', minLength: 1, title: 'Folder' },
      changedSince: { type: 'string', minLength: 1, title: 'Changed since' },
      includeDirty: { type: 'boolean', title: 'Also uncommitted changes' },
      excludeFolders: { type: 'array', title: 'Folders to leave out', items: { type: 'string', minLength: 1 } },
      limit: { type: 'integer', minimum: 1, title: 'First N slices' },
      reviewAll: { type: 'boolean', title: 'Review all slices again' },
      featureIds: { type: 'array', title: 'Selected slice IDs', items: { type: 'string' } },
    } } satisfies PluginJsonSchema;

export const CLAWPATCH_PLUGIN = definePlugin({
  id: 'happier.review.clawpatch', version: '0.0.0', displayName: 'clawpatch',
  description: { key: 'bundledPlugins.reviewSlices.description', fallback: 'Review repository slices with native evidence and resumable engine state.' },
  brand: { iconResourceId: 'brand-icon' },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: { required: [
    { id: 'clawpatch-workspace', capability: 'filesystem', reason: 'Read the admitted repository with clawpatch.',
      scope: { locations: [{ root: 'workspace' }], access: ['read'] } },
    { id: 'clawpatch-process', capability: 'process', reason: 'Run the managed clawpatch reviewer.',
      scope: { executables: [{ kind: 'managedDependency', id: CLAWPATCH_MANAGED_DEPENDENCY }, { kind: 'systemTool', id: 'git' }] } },
  ], optional: [] },
  agents: { clawpatch: { declaration: { title: 'clawpatch', primary: 'executionRuns', runtime: { kind: 'custom', managedDependency: CLAWPATCH_MANAGED_DEPENDENCY },
    runnerAgents: CLAWPATCH_RUNNER_AGENTS,
    runnerSelection: 'single',
    connectedAccounts: [], sessionModeDescriptor: AGENT_DEFINITION.sessionModeDescriptor,
    catalog: { vendorResume: { support: 'unsupported' } },
    capabilities: projectAgentCapabilitiesV2FromDefinition(AGENT_DEFINITION.core, {
      skills: { delivery: 'none', nativeDisable: 'unsupported', liveReload: 'unsupported' },
      executionRuns: { open: ['create'], checkpoint: false, stop: true, workspaceWrites: 'deny' },
    }),
  }, factory: createRuntime } },
  actions: {
    [CLAWPATCH_COUNT_ACTION]: {
      title: optionText('countSlices', 'Count slices'),
      description: optionText('countSlicesDescription', 'Count slices selected for this Hunt before any paid review.'),
      scopes: ['machine'], surfaces: ['ui', 'agent', 'plugin'], dangerLevel: 'safe', readOnly: true,
      hostAccess: ['clawpatch-workspace', 'clawpatch-process'],
      operation: { version: 1, visibility: 'activity', progress: 'indeterminate', cancellation: 'supported', presentation: { onStart: 'current' } },
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['cwd', 'options'],
        properties: {
          cwd: { type: 'string', minLength: 1 }, options: reviewOptionsSchema,
          reviewer: { type: 'object', additionalProperties: false, properties: {
            agentId: { type: 'string', minLength: 1 }, modelId: { type: 'string', minLength: 1 },
          } },
        },
      },
      resultSchema: {
        type: 'object', additionalProperties: false, required: ['count', 'unit'],
        properties: { count: { type: 'integer', minimum: 0 }, unit: { type: 'string', const: 'slices' } },
      },
      run: countClawpatchReview,
    },
  },
  executionRunProfiles: { review: {
    id: 'review', intent: 'review', title: 'clawpatch', description: { key: 'bundledPlugins.reviewSlices.text.huntForDefectsAcrossRepositorySlices', fallback: 'Hunt for defects across repository slices.' },
    promptAsset: 'review-prompt', compatibleAgents: ['clawpatch'],
    defaults: { retention: 'ephemeral', runClass: 'bounded', io: 'streaming' },
    optionsSchema: reviewOptionsSchema,
    actions: [{ kind: 'contributionAction', action: CLAWPATCH_COUNT_ACTION }],
    estimateAction: CLAWPATCH_COUNT_ACTION,
    optionsInputHints: { fields: [
      { path: 'mode', title: optionText('huntKind', "Kind of Hunt"), description: optionText('huntKindDescription', "Look for defects or for duplicate and unnecessary code."),
        widget: 'select', unsetLabel: optionText('findDefects', "Find defects"), options: [
          { value: 'default', label: optionText('findDefects', "Find defects") },
          { value: 'deslopify', label: optionText('simplify', "Simplify") },
        ] },
      { path: 'jobs', title: { key: 'bundledPlugins.reviewSlices.text.parallelSlices', fallback: 'Parallel slices' }, widget: 'integer' },
      { path: 'folder', title: { key: 'bundledPlugins.reviewSlices.text.folder', fallback: 'Folder' }, widget: 'text',
        unsetLabel: optionText('wholeRepository', "Whole repository") },
      { path: 'changedSince', title: { key: 'bundledPlugins.reviewSlices.text.changedSince', fallback: 'Changed since' }, widget: 'text',
        description: { key: 'bundledPlugins.reviewSlices.text.changedSinceDescription', fallback: 'A Git branch, tag or commit.' } },
      { path: 'includeDirty', title: optionText('includeDirty', "Also uncommitted changes"), description: optionText('includeDirtyDescription', "Include edited and untracked files along with committed changes since the selected Git ref."),
        widget: 'boolean', visibleWhen: { op: 'truthy', path: 'changedSince' } },
      { path: 'excludeFolders', title: optionText('excludeFolders', "Folders to leave out"), description: optionText('excludeFoldersDescription', "Enter one repository folder per line. Leave blank to use the usual exclusions."),
        widget: 'text_list', listSeparator: 'newline' },
      { path: 'limit', title: optionText('sliceLimit', "First N slices"), description: optionText('sliceLimitDescription', "If you set a limit, review the longest-waiting slices first. Leave blank to review all eligible slices."), widget: 'integer',
        unsetLabel: optionText('allEligibleSlices', "All eligible slices") },
      { path: 'reviewAll', title: { key: 'bundledPlugins.reviewSlices.text.reviewAll', fallback: 'Review all slices again' }, widget: 'boolean' },
      { path: 'featureIds', title: { key: 'bundledPlugins.reviewSlices.text.selectedSliceIds', fallback: 'Selected slice IDs' }, widget: 'text_list', listSeparator: 'newline' },
    ] },
    metadata: { reviewScopes: ['repository'] },
  } },
  ui: {
    views: [
      { id: 'finding-evidence', container: 'reviewFinding', target: { kind: 'app' }, renderer: 'review-content-renderer',
        title: { key: 'bundledPlugins.reviewSlices.finding', fallback: 'clawpatch evidence' } },
      { id: 'engine-options', container: 'reviewEngineOptions', target: { kind: 'app' }, renderer: 'review-content-renderer',
        title: { key: 'bundledPlugins.reviewSlices.options', fallback: 'clawpatch options' } },
    ],
    renderers: [{ id: 'review-content-renderer', kind: 'declarative',
      root: { kind: 'text', text: { key: 'bundledPlugins.reviewSlices.unavailable', fallback: 'clawpatch evidence is unavailable.' } },
      documentSource: { kind: 'resource', resourceId: 'review-presentation' } }],
  },
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
    'review-presentation': reviewPresentationResource,
    'review-prompt-resource': { kind: 'prompt', path: './resources/review-prompt.md', contentType: 'text/markdown' },
  },
  promptAssets: { 'review-prompt': { kind: 'systemPrompt', resource: 'review-prompt-resource', target: { kind: 'agent', agent: 'clawpatch' } } },
  systemTools: { git: { title: 'Git', executableNames: ['git'] } },
  managedDependencies: {
    [CLAWPATCH_MANAGED_DEPENDENCY]: {
      title: { key: 'bundledPlugins.reviewSlices.text.clawpatchExecutable', fallback: 'clawpatch executable' }, executable: 'clawpatch',
      platforms: ['linux', 'macos', 'windows'], architectures: ['x64', 'arm64'],
      sources: [{ kind: 'managedJavaScriptPackage', installId: 'dep.review-clawpatch',
        packageName: 'clawpatch', version: 'latest' }],
    },
  },
});

export const PLUGIN_MANIFEST = CLAWPATCH_PLUGIN.manifest;
export const activate = CLAWPATCH_PLUGIN.activate;
