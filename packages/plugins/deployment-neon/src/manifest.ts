import { definePlugin } from '@happier-dev/plugin-sdk';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import { neonConnectedAccountRuntime, neonPortableRuntime, organizationIdTitle } from './connectedAccounts/runtime.js';
import { accountExecution, dataActions } from './data/actions.js';
import { dataResource } from './data/resources.js';
import { dataInputResources, dataInputTypes } from './data/inputs.js';
import { nativeSelectorSchema, targetSchema } from './data/schemas.js';
import { neonDatabaseRuntime } from './data/database.js';

const resource = (actionId: string) => ({ source: 'dynamic' as const, kind: 'config' as const,
  contentType: 'application/json', scope: 'surface' as const, execution: accountExecution, runtime: dataResource(actionId) });

export const plugin = definePlugin({
  id: 'happier.deploy.neon',
  version: '0.0.0',
  displayName: { key: 'bundledPlugins.deploymentNeon.name', fallback: 'Neon deployments' },
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  activation: { events: [] },
  hostAccess: { required: [
    { id: 'neon-api', capability: 'network', reason: 'Read the selected Neon resources and manage approved projects and preview branches.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://console.neon.tech' }], methods: ['GET', 'POST', 'DELETE'] } },
    { id: 'deploy-manage', capability: 'connectedAccounts', reason: 'Use the selected Neon management credential.',
      scope: { serviceRefs: ['neon'], operations: ['use'], materializationKinds: ['httpHeaders'] } },
  ], optional: [] },
  connectedAccountDescriptors: { neon: {
    declaration: { title: 'Neon',
      description: { key: 'bundledPlugins.deploymentNeon.text.createAManagementApiKeyAtHttps', fallback: 'Create a management API key at https://console.neon.tech: open Settings > API keys in your profile or selected organization. Choose its organization and optionally one existing project. Project-scoped keys cannot create organization projects. Setup verifies the selected scope; Neon checks permission for each operation.' },
      authentication: { account: { artifactId: 'account-runtime', exportName: 'activateAccount' }, defaultModeId: 'token', modes: [{ id: 'token', kind: 'manual', title: { key: 'bundledPlugins.deploymentNeon.text.managementApiKey', fallback: 'Management API key' }, apiKey: true,
        // 2026-12-18: Chromium blocked the organization verification GET. Neon
        // returned 204 to OPTIONS without Access-Control-Allow-Origin.
        browserReachability: 'unreachable',
        setup: {
          url: 'https://console.neon.tech',
          checklist: [{ key: 'bundledPlugins.deploymentNeon.text.openApiKeysInYourNeonAccount', fallback: 'Open API keys in your Neon account settings or the selected organization settings and create a management API key.' }, { key: 'bundledPlugins.deploymentNeon.text.chooseAccessForTheOrganizationOrProject', fallback: 'Choose access for the organization or project you want to manage.' }, { key: 'bundledPlugins.deploymentNeon.text.copyTheKeyWhenItIsShown', fallback: 'Copy the key when it is shown. For a project-scoped key, enter the project ID.' }],
          createKeyTitle: { key: 'bundledPlugins.deploymentNeon.text.openNeonConsole', fallback: 'Open Neon Console' },
        },
        credentialOrigin: 'authentication', outcomeReconciliation: 'none', directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
        credentialFieldKeys: { token: 'token' },
        fields: [{ id: 'token', title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, secret: true, schema: { type: 'string', minLength: 1 } }],
        configuration: { scope: 'account', changeBehavior: 'reconnect', fields: [
          { id: 'organizationId', title: organizationIdTitle,
            description: { key: 'bundledPlugins.deploymentNeon.text.organizationDiscovery', fallback: 'Leave it empty and Happier finds it from the key. Only a key that reaches several organizations needs it.' },
            required: false, secret: false, schema: { type: 'string', minLength: 1 } },
          { id: 'projectId', title: { key: 'bundledPlugins.shared.projectId', fallback: 'Project ID' }, description: { key: 'bundledPlugins.deploymentNeon.text.optionalExactProjectForAProjectScoped', fallback: 'Optional exact project for a project-scoped key.' }, required: false, secret: false, schema: { type: 'string', minLength: 1 } },
        ] },
      }] } }, runtime: neonConnectedAccountRuntime, accountRuntime: neonPortableRuntime,
  } },
  actions: dataActions,
  inputTypes: dataInputTypes,
  resources: { 'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
    ...dataInputResources, 'projects-list-resource': resource('projects-list-read'), 'provision-options-resource': resource('provision-options-read'),
    'branches-list-resource': resource('branches-list-read') },
  deploymentTargets: { database: { role: 'data', title: 'Neon', icon: 'server-outline', targetKind: 'neon',
    targetSchema: targetSchema.jsonSchema, linkSchema: targetSchema.jsonSchema, nativeSelectorSchema,
    dataV1: { database: { engineId: 'postgresql', runtime: neonDatabaseRuntime }, projects: { list: 'projects-list-resource', listAction: 'projects-list-read', provisionOptions: 'provision-options-resource',
      provisionOptionsAction: 'provision-options-read', provision: 'projects-provision', link: 'projects-link', delete: 'projects-delete', observe: 'projects-observe' },
      branches: { list: 'branches-list-resource', listAction: 'branches-list-read', create: 'branches-create', delete: 'branches-delete',
        previewChoices: true, providerNativePreview: true,
        previewInput: { name: { kind: 'input', name: 'preview', path: ['name'] },
          initialization: { kind: 'literal', value: 'parent-schema' },
          correlation: { kind: 'input', name: 'preview', path: ['correlation'] } } },
      connectionSecret: { save: 'connections-save', previewSaveDuringBranchCreate: true, previewInput: {
        id: { kind: 'literal', value: 'database' },
        purpose: { kind: 'literal', value: 'data.connection' },
        audience: { kind: 'input', name: 'preview', path: ['audience'] },
        labels: { kind: 'literal', value: { DATABASE_URL: 'Preview application database', DIRECT_URL: 'Preview migration database' } },
      } } },
  } },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
