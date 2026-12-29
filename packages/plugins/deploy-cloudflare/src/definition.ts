import type { DefinePluginInput } from '@happier-dev/plugin-sdk';
import type { PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import { CLOUDFLARE_ACCOUNT_ID, cloudflareConnectedAccountRuntime } from './connectedAccounts/runtime.js';
import { cloudflarePortableAuthentication } from './connectedAccounts/portableAuthentication.js';
import { cloudflareClientPermissionGuide, cloudflarePermissionGuide, cloudflareFeatureNames } from './connectedAccounts/permissions.js';
import { tunnelActions } from './platform/tunnel.js';
import { zoneActions } from './platform/zone.js';
import { selectionActions } from './platform/selections.js';
import { workerActions, workerLinkSchema } from './platform/workersActions.js';
import { pagesSelectorSchema, workersSelectorSchema } from './platform/targetSelection.js';
import { pagesCreate, pagesCreateResourceField, workersCreate, workersCreateResourceField } from './platform/create.js';
import { cloudflareHostedGitKinds } from './platform/pagesSource.js';
import { pagesLink, pagesLinkSchema } from './platform/pagesPrepare.js';
import { pagesBuildSettingsActions } from './platform/pagesBuildSettings.js';
import { pagesLifecycleActions } from './platform/pagesDeploy.js';
import { pagesTrafficActions } from './platform/traffic.js';
import { workerTrafficActions } from './platform/workerTraffic.js';
import { pagesLogsActions, workersLogsActions } from './platform/logs.js';
import { domainActions } from './platform/domains.js';
import { variableActions } from './platform/variables.js';
import { dnsRecordActions } from './platform/dnsRecords.js';
import { workersAddressAccessId } from './platform/workers.js';

import { targetOptionResources, targetOptionsRead, targetOptionInputTypes } from './platform/targetOptions.js';
import { cloudflareDeploymentStatusIntervalMs } from './platform/hostedDeployment.js';
import { inspect, productInspectActions } from './platform/inspect.js';

const accountConfiguration = {
  scope: 'account', changeBehavior: 'reconnect', fields: [{ id: 'accountId', title: { key: 'bundledPlugins.deployCloudflare.text.accountId', fallback: 'Account ID' },
    description: { key: 'bundledPlugins.deployCloudflare.text.theCloudflareAccountThatOwnsYourResources', fallback: 'The Cloudflare account that owns your resources.' },
    schema: { type: 'string', pattern: '^[a-fA-F0-9]{32}$' }, required: true, secret: false }],
} as const;

const oauthConfiguration = { scope: 'account', changeBehavior: 'reconnect', fields: [
  { ...accountConfiguration.fields[0], required: false },
  // How to register the client is the browser mode's `setup` guide; the fields say only what they hold.
  { id: 'clientId', title: { key: 'bundledPlugins.shared.oauthClientId', fallback: 'OAuth client ID' }, presentation: { advanced: true },
    schema: { type: 'string', minLength: 1 }, required: false, secret: false },
  { id: 'registeredScopes', title: { key: 'bundledPlugins.deployCloudflare.text.registeredApiScopeIds', fallback: 'Registered API scope IDs' }, presentation: { advanced: true },
    description: { key: 'bundledPlugins.deployCloudflare.text.theScopeIdsYouRegisteredSeparatedBy', fallback: 'The scope IDs you registered, separated by spaces.' },
    schema: { type: 'string', minLength: 1 }, required: false, secret: false },
] } as const;

const tokenConfiguration = { ...accountConfiguration, fields: [...accountConfiguration.fields,
  { id: 'features', title: { key: 'bundledPlugins.deployCloudflare.text.features', fallback: 'Features' }, description: { key: 'bundledPlugins.deployCloudflare.text.checkReadAccessForTheFeaturesYou', fallback: 'Check read access for the features you plan to use. Cloudflare checks write permissions when you use each feature.' },
    schema: { type: 'array', items: { type: 'string', enum: cloudflareFeatureNames } },
    default: [], required: false, secret: false },
  { id: 'tokenOwner', title: { key: 'bundledPlugins.deployCloudflare.text.tokenOwner', fallback: 'Token owner' }, description: { key: 'bundledPlugins.deployCloudflare.text.accountTokensSupportPagesTunnelAndDns', fallback: 'Account tokens support Workers uploads, Pages, Tunnel and DNS. Workers Builds requires a user token.' },
    presentation: { options: [
      { value: 'user', title: { key: 'bundledPlugins.deployCloudflare.text.userToken', fallback: 'User token' } },
      { value: 'account', title: { key: 'bundledPlugins.deployCloudflare.text.accountToken', fallback: 'Account token' } },
    ] },
    schema: { type: 'string', enum: ['user', 'account'] }, default: 'user', required: false, secret: false },
  { id: 'zoneId', title: { key: 'bundledPlugins.deployCloudflare.text.dnsZoneId', fallback: 'DNS zone ID' }, description: { key: 'bundledPlugins.deployCloudflare.text.optionalZoneForDnsRecordChanges', fallback: 'Optional zone for DNS record changes.' },
    schema: { type: 'string', pattern: '^[a-fA-F0-9]{32}$' }, required: false, secret: false },
] } as const;

type CloudflareActionDeclarations = typeof productInspectActions & typeof tunnelActions & typeof zoneActions & typeof selectionActions
  & typeof workerActions & typeof workerTrafficActions & typeof pagesLifecycleActions & typeof pagesTrafficActions & typeof pagesLogsActions & typeof workersLogsActions & typeof domainActions & typeof variableActions & typeof dnsRecordActions & typeof pagesBuildSettingsActions & Readonly<{
    'target-options-read': typeof targetOptionsRead;
    'targets-inspect-v1': typeof inspect;
    'pages-link': typeof pagesLink;
    'pages-create': typeof pagesCreate;
    'workers-create': typeof workersCreate;
  }>;

const actions: Readonly<{
  [TId in keyof CloudflareActionDeclarations]: PluginActionDefinition<
    Omit<CloudflareActionDeclarations[TId], 'run' | 'observeRead'>>;
}> = { 'target-options-read': targetOptionsRead, ...productInspectActions, ...tunnelActions, ...zoneActions, ...selectionActions, ...workerActions, ...workerTrafficActions, ...pagesLifecycleActions, ...pagesBuildSettingsActions, ...pagesTrafficActions, ...pagesLogsActions, ...workersLogsActions, ...domainActions, ...variableActions, ...dnsRecordActions, 'targets-inspect-v1': inspect, 'pages-link': pagesLink, 'pages-create': pagesCreate, 'workers-create': workersCreate } as const;

const deploymentTargets = { workers: { statusIntervalMs: cloudflareDeploymentStatusIntervalMs, role: 'runtime', title: 'Cloudflare Workers', targetKind: 'cloudflare-workers', icon: 'server-outline',
    createResourceField: workersCreateResourceField,
    description: { key: 'bundledPlugins.deployCloudflare.text.runsAtTheEdgeOnCloudflaresNetwork', fallback: 'Runs at the edge on Cloudflare’s network' },
    plans: [
      {
        "id": "workers-free",
        "title": "Free",
        "price": {
          "amount": "0",
          "currency": "USD",
          "unit": "month"
        },
        "facts": [
          {
            "label": { key: 'bundledPlugins.shared.requests', fallback: "Requests" },
            "value": { key: 'bundledPlugins.deployCloudflare.text.n100000ADay', fallback: "100,000 a day" }
          },
          {
            "label": { key: 'bundledPlugins.deployCloudflare.text.cpuTime', fallback: "CPU time" },
            "value": { key: 'bundledPlugins.deployCloudflare.text.n10MsPerInvocation', fallback: "10 ms per invocation" }
          }
        ],
        "included": [
          { key: 'bundledPlugins.deployCloudflare.text.noDataTransferCharges', fallback: "No data transfer charges" }
        ],
        "source": {
          "url": "https://developers.cloudflare.com/workers/platform/pricing/",
          "checkedAt": "2026-11-16"
        }
      },
      {
        "id": "workers-paid",
        "title": "Paid",
        "price": {
          "amount": "5",
          "currency": "USD",
          "unit": "month"
        },
        "facts": [
          {
            "label": { key: 'bundledPlugins.shared.requests', fallback: "Requests" },
            "value": { key: 'bundledPlugins.deployCloudflare.text.n10mAMonth', fallback: "10M a month" }
          },
          {
            "label": { key: 'bundledPlugins.deployCloudflare.text.cpuTime', fallback: "CPU time" },
            "value": { key: 'bundledPlugins.deployCloudflare.text.n30mMsAMonth', fallback: "30M ms a month" }
          },
          {
            "label": { key: 'bundledPlugins.deployCloudflare.text.extraRequests', fallback: "Extra requests" },
            "price": {
              "amount": "0.30",
              "currency": "USD",
              "unit": "1M requests"
            }
          },
          {
            "label": { key: 'bundledPlugins.deployCloudflare.text.extraCpuTime', fallback: "Extra CPU time" },
            "price": {
              "amount": "0.02",
              "currency": "USD",
              "unit": "1M CPU ms"
            }
          }
        ],
        "included": [
          { key: 'bundledPlugins.deployCloudflare.text.noDataTransferCharges', fallback: "No data transfer charges" },
          { key: 'bundledPlugins.deployCloudflare.text.pagesFunctionsUsageIncludedInWorkersBilling', fallback: "Pages Functions usage included in Workers billing" }
        ],
        "source": {
          "url": "https://developers.cloudflare.com/workers/platform/pricing/",
          "checkedAt": "2026-11-16"
        }
      }
    ],
    accepts: ['workers'], needs: ['repository', 'stateless'], sources: { gitIntegration: cloudflareHostedGitKinds, upload: true },
    targetSchema: { type: 'object', properties: {}, additionalProperties: false }, linkSchema: workerLinkSchema,
    nativeSelectorSchema: workersSelectorSchema, gitSource: { guarantee: 'exactCommit', create: 'branchHead' },
    actions: { inspect: 'workers-inspect', link: 'workers-link', create: 'workers-create', deploy: 'workers-deploy', observe: 'workers-observe', cancel: 'workers-cancel', teardown: 'workers-teardown', promote: 'workers-promote', rollback: 'workers-rollback',
      logs: { build: 'workers-build-logs-read' },
      variables: { read: 'workers-variables-read', sync: 'workers-variables-sync' },
      domains: { read: 'workers-domains-read', add: 'workers-domains-add', verify: 'workers-domains-verify', remove: 'workers-domains-remove' } } },
    pages: { statusIntervalMs: cloudflareDeploymentStatusIntervalMs, role: 'runtime', title: 'Cloudflare Pages', targetKind: 'cloudflare-pages', icon: 'server-outline',
      createResourceField: pagesCreateResourceField,
      accepts: ['static'], needs: ['stateless'], sources: { gitIntegration: cloudflareHostedGitKinds, upload: true },
      nativeSelectorSchema: pagesSelectorSchema, gitSource: { guarantee: 'branchHead', create: 'branchHead' },
      description: { key: 'bundledPlugins.deployCloudflare.text.staticSites', fallback: 'Static sites' },
      plans: [
        {
          "id": "free",
          "title": "Free",
          "price": {
            "amount": "0",
            "currency": "USD",
            "unit": "month"
          },
          "facts": [
            {
              "label": { key: 'bundledPlugins.deployCloudflare.text.builds', fallback: "Builds" },
              "value": { key: 'bundledPlugins.deployCloudflare.text.n500AMonth', fallback: "500 a month" }
            },
            {
              "label": { key: 'bundledPlugins.deployCloudflare.text.atATime', fallback: "At a time" },
              "value": { key: 'bundledPlugins.deployCloudflare.text.n1Build', fallback: "1 build" }
            },
            {
              "label": { key: 'bundledPlugins.deployCloudflare.text.projects', fallback: "Projects" },
              "value": { key: 'bundledPlugins.deployCloudflare.text.n100PerAccount', fallback: "100 per account" }
            }
          ],
          "included": [
            { key: 'bundledPlugins.deployCloudflare.text.customDomains', fallback: "Custom domains" },
            { key: 'bundledPlugins.shared.previewDeployments', fallback: "Preview deployments" },
            { key: 'bundledPlugins.deployCloudflare.text.functionsBilledSeparatelyAsWorkers', fallback: "Functions billed separately as Workers" }
          ],
          "source": {
            "url": "https://developers.cloudflare.com/pages/platform/limits/",
            "checkedAt": "2026-11-16"
          }
        }
      ],
      targetSchema: { type: 'object', properties: {}, additionalProperties: false }, linkSchema: pagesLinkSchema,
      actions: { inspect: 'pages-inspect', link: 'pages-link', create: 'pages-create', deploy: 'pages-deploy', observe: 'pages-observe', findPreview: 'pages-find-preview', rollback: 'pages-rollback', teardown: 'pages-teardown', logs: { build: 'pages-build-logs-read' },
        variables: { read: 'pages-variables-read', sync: 'pages-variables-sync' },
        domains: { read: 'pages-domains-read', add: 'pages-domains-add', verify: 'pages-domains-verify', remove: 'pages-domains-remove' } } } } as const;

export const definition: Pick<DefinePluginInput<typeof actions>,
  'version' | 'displayName' | 'entrypoints' | 'activation' | 'hostAccess' | 'inputTypes' | 'brand'
  | 'resources' | 'connectedAccountDescriptors'> & Readonly<{
  id: 'happier.deploy.cloudflare'; actions: typeof actions; deploymentTargets: typeof deploymentTargets;
}> = {
  id: 'happier.deploy.cloudflare',
  version: '0.0.0',
  displayName: { key: 'bundledPlugins.deployCloudflare.name', fallback: 'Cloudflare deployments' },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  activation: { events: [] },
  hostAccess: { required: [{ id: 'cloudflare-api', capability: 'network',
    reason: 'Verify the token, selected account and selected feature resources before saving.',
    scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://api.cloudflare.com' }], methods: ['GET'] },
  }, { id: 'cloudflare-tunnel', capability: 'network', reason: 'Create or adopt the reviewed remote tunnel, read its connector token and reconcile owned configuration and DNS records.',
    scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://api.cloudflare.com' }], methods: ['GET', 'POST', 'PUT', 'DELETE'] },
  }, { id: 'cloudflare-workers', capability: 'network', reason: 'Inspect, deploy or delete the selected Worker or Preview and manage its reviewed builds.',
    scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://api.cloudflare.com' }], methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
  }, { id: workersAddressAccessId, capability: 'network', reason: 'Confirm that the selected Worker answers on its public workers.dev address.',
    scope: { targets: [{ kind: 'httpsHostSuffix', hostSuffix: 'workers.dev' }], methods: ['GET'] },
  }, { id: 'cloudflare-pages', capability: 'network', reason: 'Adopt an existing Pages project and upload the reviewed prepared assets and Functions.',
    scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://api.cloudflare.com' }], methods: ['GET', 'POST', 'PATCH', 'DELETE'] },
  }, { id: 'cloudflare-oauth', capability: 'network', reason: 'Exchange, refresh and revoke the registered Cloudflare OAuth authorization.',
    scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://dash.cloudflare.com' }], methods: ['GET', 'POST'] },
  }, { id: 'cloudflare-dns', capability: 'network', reason: 'Read and create the reviewed DNS records in the selected Cloudflare zone.',
    scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://api.cloudflare.com' }], methods: ['GET', 'POST'] },
  }, { id: 'deploy.manage', capability: 'connectedAccounts', reason: 'Use the selected Cloudflare deployment account.',
    scope: { serviceRefs: [CLOUDFLARE_ACCOUNT_ID], operations: ['use'], materializationKinds: ['httpHeaders'] },
  }, { id: 'tunnel.manage', capability: 'connectedAccounts', reason: 'Manage the reviewed Cloudflare tunnel routes with the selected account.',
    scope: { serviceRefs: [CLOUDFLARE_ACCOUNT_ID], operations: ['use'], materializationKinds: ['httpHeaders'] },
  }], optional: [] },
  inputTypes: targetOptionInputTypes,
  // Cloudflare's mark beside its name: Simple Icons 13.21.0 (CC0-1.0), brand orange #F38020.
  brand: { iconResourceId: 'brand-icon' },
  resources: { 'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' }, ...targetOptionResources },
  actions,
  deploymentTargets,
  connectedAccountDescriptors: { [CLOUDFLARE_ACCOUNT_ID]: {
    declaration: { title: 'Cloudflare',
      description: { key: 'bundledPlugins.deployCloudflare.text.connectCloudflareToDeployWorkersAndPages', fallback: 'Connect Cloudflare to deploy Workers and Pages or manage tunnels and DNS.' },
      capabilities: ['usage'],
      authentication: { account: { artifactId: 'connected-account-authentication', exportName: 'activate' }, defaultModeId: 'oauth', modes: [
        // No callbackUrl: the attempt uses the Home's Connected Account relay.
        { id: 'oauth', kind: 'oauthAuthorizationCode', title: { key: 'bundledPlugins.deployCloudflare.text.signInWithCloudflare', fallback: 'Sign in with Cloudflare' },
          clientConfiguration: { clientIdFieldId: 'clientId', scopesFieldId: 'registeredScopes' },
          postAuthenticationFieldIds: ['accountId'],
          setup: { url: 'https://dash.cloudflare.com/?to=/:account/oauth-clients',
            checklist: [{ key: 'bundledPlugins.deployCloudflare.text.registerAnOauthClientInCloudflare', fallback: 'Register an OAuth client in [Cloudflare]' }, { key: 'bundledPlugins.deployCloudflare.text.chooseAuthorizationCodeWithPkceAndNo', fallback: 'Choose Authorization Code with PKCE and no client secret.' },
              { key: 'bundledPlugins.deployCloudflare.text.addTheRedirectUrlBelowGrantThe', fallback: 'Add the redirect URL below, grant the scopes below, then paste the client ID and scope IDs.' }],
            permissions: cloudflareClientPermissionGuide },
          pkce: 'required', outcomeReconciliation: 'none', configuration: oauthConfiguration },
        { id: 'token', kind: 'manual', title: { key: 'bundledPlugins.shared.apiToken', fallback: 'API token' }, credentialOrigin: 'authentication', outcomeReconciliation: 'none',
          // Cloudflare token verification returns HTTP 400 without allow-origin on browser preflight (2026-12-18 zero-Machine web QA).
          browserReachability: 'unreachable',
          credentialFieldKeys: { token: 'token' },
          directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 }, configuration: tokenConfiguration,
          setup: { url: 'https://dash.cloudflare.com/profile/api-tokens',
            checklist: [{ key: 'bundledPlugins.deployCloudflare.text.openApiTokensInCloudflare', fallback: 'Open [API tokens in Cloudflare]' }, { key: 'bundledPlugins.deployCloudflare.text.createATokenWithThePermissionsBelow', fallback: 'Create a token with the permissions below for what you’ll use.' }, { key: 'bundledPlugins.deployCloudflare.text.copyItThenPasteItBelow', fallback: 'Copy it, then paste it below.' }],
            permissions: cloudflarePermissionGuide },
          fields: [{ id: 'token', title: { key: 'bundledPlugins.shared.apiToken', fallback: 'API token' }, secret: true, schema: { type: 'string', minLength: 1 },
            description: { key: 'bundledPlugins.deployCloudflare.text.happierChecksTheSelectedAccountAndRead', fallback: 'Happier checks the selected account and read access for the features you choose.' } }],
        },
      ] },
    }, runtime: cloudflareConnectedAccountRuntime, accountRuntime: cloudflarePortableAuthentication,
  } },
} as const;
