import { definePlugin } from '@happier-dev/plugin-sdk';
import { projectPrepareResultSchema } from './platform/prepare.js';
import { accountActions } from './platform/accountActions.js';
import { pluginIdentity, runtimeTargetId, vercelDeploymentStatusIntervalMs } from './identity.js';
import { uploadAction } from './platform/upload.js';
import { targetInputTypes, targetOptionsResources } from './platform/options.js';
import { vercelGitIntegrations } from './platform/operations.js';
import { vercelSelectorSchema } from './platform/selection.js';
import { projectCreateResourceField } from './platform/create.js';

const locales = ['ca', 'de', 'en', 'es', 'fr', 'it', 'ja', 'pl', 'pt', 'ru', 'zh-Hans', 'zh-Hant'] as const;

export const plugin = definePlugin({
  ...pluginIdentity,
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  activation: { events: [] },
  ui: {
    views: [{
      id: 'environment-provider', container: 'appPage', target: { kind: 'deploymentEnvironment' },
      title: { key: 'plugins.deployVercel.text.vercelProject', fallback: 'Vercel project' }, renderer: 'environment-provider-native',
    }],
    renderers: [{
      id: 'environment-provider-native', kind: 'reactNative', artifact: 'environment-provider',
      requiredHostMethods: ['readResource', 'watchResource'],
    }],
    translations: locales.map(locale => ({ locale, resourceId: `i18n-${locale.toLowerCase()}` })),
  },
  hostAccess: { required: [{ id: 'vercel-api', capability: 'network', reason: 'Inspect the selected Vercel project and manage its reviewed deployments.',
    scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://api.vercel.com' }], methods: ['GET', 'POST', 'PATCH', 'DELETE'] },
  }, { id: 'deploy.manage', capability: 'connectedAccounts', reason: 'Use the selected Vercel deployment account.',
    scope: { serviceRefs: [{ pluginId: 'happier.machine.vercel', localId: 'vercel-account' }], operations: ['use'], materializationKinds: ['httpHeaders', 'environment'] },
  }], optional: [] },
  actions: { ...accountActions, 'deploy-upload-v1': uploadAction },
  // Vercel's mark beside its name: the same packaged triangle as the Vercel AI Gateway plugin, inked like text.
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
    ...targetOptionsResources,
    ...Object.fromEntries(locales.map(locale => [`i18n-${locale.toLowerCase()}`,
      { kind: 'asset' as const, path: `assets/i18n/${locale}.json`, contentType: 'application/json' }])),
  },
  inputTypes: targetInputTypes,
  deploymentTargets: { [runtimeTargetId]: { statusIntervalMs: vercelDeploymentStatusIntervalMs, role: 'runtime', title: 'Vercel', targetKind: 'vercel', icon: 'server-outline',
    createResourceField: projectCreateResourceField,
    description: { key: 'plugins.deployVercel.text.hostingFromTheMakersOfNextJs', fallback: 'Hosting from the makers of Next.js' },
    plans: [
      {
        "id": "hobby",
        "title": "Hobby",
        "price": {
          "amount": "0",
          "currency": "USD",
          "unit": "month"
        },
        "facts": [
          {
            "label": { key: 'plugins.deployVercel.text.seats', fallback: "Seats" },
            "value": { key: 'plugins.deployVercel.text.n1Developer', fallback: "1 developer" }
          },
          {
            "label": { key: 'plugins.deployVercel.text.transfer', fallback: "Transfer" },
            "value": { key: 'plugins.deployVercel.text.n100GbAMonth', fallback: "100 GB a month" }
          },
          {
            "label": { key: 'plugins.deployVercel.text.cdnRequests', fallback: "CDN requests" },
            "value": { key: 'plugins.deployVercel.text.n1mAMonth', fallback: "1M a month" }
          },
          {
            "label": { key: 'plugins.deployVercel.text.moreUsage', fallback: "More usage" },
            "value": { key: 'plugins.deployVercel.text.notAvailable', fallback: "Not available" }
          }
        ],
        "included": [
          { key: 'plugins.deployVercel.text.personalNonCommercialProjects', fallback: "Personal, non-commercial projects" },
          { key: 'plugins.deployVercel.text.automaticHttps', fallback: "Automatic HTTPS" },
          { key: 'bundledPlugins.shared.previewDeployments', fallback: "Preview deployments" }
        ],
        "source": {
          "url": "https://vercel.com/docs/plans/hobby",
          "checkedAt": "2026-11-16"
        }
      },
      {
        "id": "pro",
        "title": "Pro",
        "price": {
          "amount": "20",
          "currency": "USD",
          "unit": "month"
        },
        "facts": [
          {
            "label": { key: 'plugins.deployVercel.text.seats', fallback: "Seats" },
            "value": { key: 'plugins.deployVercel.text.n1Seat', fallback: "1 seat" }
          },
          {
            "label": { key: 'plugins.deployVercel.text.extraSeat', fallback: "Extra seat" },
            "price": {
              "amount": "20",
              "currency": "USD",
              "unit": "month"
            }
          },
          {
            "label": { key: 'plugins.deployVercel.text.usageCredit', fallback: "Usage credit" },
            "price": {
              "amount": "20",
              "currency": "USD",
              "unit": "month"
            }
          },
          {
            "label": { key: 'plugins.deployVercel.text.transfer', fallback: "Transfer" },
            "value": { key: 'plugins.deployVercel.text.n1TbAMonth', fallback: "1 TB a month" }
          },
          {
            "label": { key: 'plugins.deployVercel.text.cdnRequests', fallback: "CDN requests" },
            "value": { key: 'plugins.deployVercel.text.n1mAMonth', fallback: "1M a month" }
          },
          {
            "label": { key: 'plugins.deployVercel.text.moreUsage', fallback: "More usage" },
            "value": { key: 'plugins.deployVercel.text.onDemandBilling', fallback: "On-demand billing" }
          }
        ],
        "included": [
          { key: 'plugins.deployVercel.text.freeViewerSeats', fallback: "Free viewer seats" },
          { key: 'bundledPlugins.shared.teamCollaboration', fallback: "Team collaboration" },
          { key: 'plugins.deployVercel.text.spendManagement', fallback: "Spend management" }
        ],
        "source": {
          "url": "https://vercel.com/docs/plans/pro-plan",
          "checkedAt": "2026-11-16"
        }
      }
    ],
    accepts: ['static', 'server'], needs: ['repository', 'stateless'],
    sources: { gitIntegration: vercelGitIntegrations.map(provider => provider.kind), upload: true },
    nativeSelectorSchema: vercelSelectorSchema, gitSource: { guarantee: 'exactCommit', create: 'branchHead' },
    targetSchema: { type: 'object', properties: {}, additionalProperties: false }, linkSchema: projectPrepareResultSchema,
    actions: { inspect: 'targets-inspect-v1', link: 'project-link', create: 'project-create', deploy: 'deploy', uploadDeploy: 'deploy-upload-v1', observe: 'observe', findPreview: 'find-preview', cancel: 'cancel', promote: 'promote', rollback: 'rollback', teardown: 'teardown',
      logs: { build: 'build-logs-read', runtime: 'runtime-logs-read' }, variables: { read: 'variables-read', sync: 'variables-sync' },
      domains: { read: 'domains-read', add: 'domains-add', verify: 'domains-verify', remove: 'domains-remove' } } } },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
