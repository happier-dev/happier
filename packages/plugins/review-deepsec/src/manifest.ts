import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import { definePlugin } from '@happier-dev/plugin-sdk';
import type { AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';

import { AGENT_DEFINITION } from './agent/definition.js';
import { countDeepSecAudit, DEEPSEC_COUNT_ACTION } from './agent/reviews/countAction.js';
import { createDeepSecExecutionRunFactory } from './agent/reviews/execution.js';
import { DEEPSEC_RUNNER_AGENTS } from './agent/reviews/modelAccess.js';
import { createDeepSecReviewExecutionProfile } from './agent/reviews/profile.js';
import { DEEPSEC_SYSTEM_TOOL_ID } from './agent/reviews/systemTool.js';
import { DEEPSEC_PROVIDER_ENV_KEYS } from './agent/providerBinding.js';


const createDeepSecRuntime: AgentRuntimeFactory = () => Object.freeze({
  executionRuns: createDeepSecExecutionRunFactory(),
});

const locales = ['en', 'ca', 'de', 'es', 'fr', 'it', 'ja', 'pl', 'pt', 'ru', 'zh-Hans', 'zh-Hant'] as const;
const translations = locales.map(locale => ({ locale, resourceId: `i18n-${locale.toLowerCase()}` }));

export const DEEPSEC_PLUGIN = definePlugin({
  id: 'happier.review.deepsec',
  version: '0.0.0',
  displayName: { key: 'bundledPlugins.reviewDeepsec.name', fallback: 'DeepSec review engine' },
  description: { key: 'bundledPlugins.reviewDeepsec.description', fallback: 'Runs DeepSec as a review and security-review execution engine.' },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: {
    required: [{
      id: 'deepsec-workspace',
      capability: 'filesystem',
      reason: 'Use the admitted Agent workspace as the DeepSec process working directory.',
      scope: {
        locations: [{ root: 'workspace' }],
        access: ['read'],
      },
    }, {
      id: 'ai-gateway-api-key',
      capability: 'environment',
      reason: 'Read AI_GATEWAY_API_KEY for DeepSec readiness and admitted review execution.',
      scope: { keys: ['AI_GATEWAY_API_KEY'] },
    }, {
      id: 'deepsec-process',
      capability: 'process',
      reason: 'Launch the user-installed DeepSec CLI for an admitted review run.',
      scope: {
        executables: [{ kind: 'systemTool', id: DEEPSEC_SYSTEM_TOOL_ID }],
        envKeys: [...DEEPSEC_PROVIDER_ENV_KEYS],
      },
    }],
    optional: [],
  },
  agents: {
    deepsec: {
      declaration: {
        title: 'DeepSec',
        connectedAccounts: [],
        runnerAgents: DEEPSEC_RUNNER_AGENTS,
        runnerSelection: 'single',
        runtime: { kind: 'custom' },
        cli: {
          executable: {
            binaryName: 'deepsec',
            knownUserBinDirSuffixes: null,
            sourcePreference: 'system-first',
          },
          install: {
            managed: { kind: 'managed_package', packageName: 'deepsec', binaryName: 'deepsec' },
            manual: { kind: 'command' },
            guideUrl: 'https://github.com/vercel-labs/deepsec',
            docsUrl: null,
          },
          auth: {
            support: 'status_only',
            environmentVariables: ['AI_GATEWAY_API_KEY'],
            missingCredentialState: 'unknown',
            loginLaunches: [],
          },
        },
        sessionModeDescriptor: AGENT_DEFINITION.sessionModeDescriptor,
        primary: 'executionRuns',
        catalog: {
          agentCliSystemTool: { toolId: DEEPSEC_SYSTEM_TOOL_ID },
          vendorResume: { support: AGENT_DEFINITION.core.resume.vendorResume },
        },
        capabilities: projectAgentCapabilitiesV2FromDefinition(AGENT_DEFINITION.core, { skills: { delivery: 'none', nativeDisable: 'unsupported', liveReload: 'unsupported' }, executionRuns: { open: ['create'], checkpoint: false, stop: true } }),
      },
      factory: createDeepSecRuntime,
    },
  },
  actions: {
    [DEEPSEC_COUNT_ACTION]: {
      title: { key: 'deepSec.options.count.title', fallback: 'Count files' },
      description: { key: 'deepSec.options.count.description', fallback: 'Count files before applying the file limit or starting a paid investigation.' },
      scopes: ['machine'],
      surfaces: ['ui', 'agent', 'plugin'],
      dangerLevel: 'safe',
      readOnly: true,
      hostAccess: ['deepsec-process', 'deepsec-workspace'],
      operation: { version: 1, visibility: 'activity', progress: 'indeterminate', cancellation: 'supported', presentation: { onStart: 'current' } },
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['cwd', 'options'],
        properties: {
          cwd: { type: 'string', minLength: 1 },
          options: { type: 'object' },
          reviewer: { type: 'object', additionalProperties: false, properties: {
            agentId: { type: 'string', minLength: 1 }, modelId: { type: 'string', minLength: 1 },
          } },
        },
      },
      resultSchema: {
        type: 'object', additionalProperties: false, required: ['count', 'unit'],
        properties: { count: { type: 'integer', minimum: 0 }, unit: { type: 'string', const: 'files' } },
      },
      run: countDeepSecAudit,
    },
  },
  executionRunProfiles: {
    review: createDeepSecReviewExecutionProfile('review'),
    'repository-security-audit': createDeepSecReviewExecutionProfile('repository_security_audit'),
  },
  ui: { translations },
  resources: {
    ...Object.fromEntries(translations.map(({ locale, resourceId }) => [resourceId, {
      kind: 'asset' as const, path: `resources/i18n/${locale}.json`, contentType: 'application/json',
    }])),
    'review-prompt-resource': {
      kind: 'prompt',
      path: './resources/review-prompt.md',
      contentType: 'text/markdown',
    },
    'repository-security-audit-prompt-resource': {
      kind: 'prompt',
      path: './resources/repository-security-audit-prompt.md',
      contentType: 'text/markdown',
    },
  },
  promptAssets: {
    'review-prompt': {
      kind: 'systemPrompt',
      resource: 'review-prompt-resource',
      target: { kind: 'agent', agent: 'deepsec' },
    },
    'repository-security-audit-prompt': {
      kind: 'systemPrompt',
      resource: 'repository-security-audit-prompt-resource',
      target: { kind: 'agent', agent: 'deepsec' },
    },
  },
  systemTools: {
    [DEEPSEC_SYSTEM_TOOL_ID]: {
      title: 'DeepSec CLI',
      executableNames: ['deepsec'],
    },
  },
});

export const PLUGIN_MANIFEST = DEEPSEC_PLUGIN.manifest;
