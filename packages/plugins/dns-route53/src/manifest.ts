import { definePlugin } from '@happier-dev/plugin-sdk';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import { ROUTE53_ACCOUNT_ID, route53Account } from './account.js';
import { dnsActions } from './dnsActions.js';
import { ROUTE53_ORIGIN } from './route53Api.js';

const locales = ['ca', 'de', 'en', 'es', 'fr', 'it', 'ja', 'pl', 'pt', 'ru', 'zh-Hans', 'zh-Hant'] as const;
const text = (key: string, fallback: string) => ({ key: `plugins.dnsRoute53.text.${key}`, fallback });

export const plugin = definePlugin({
  id: 'happier.dns.route53', version: '0.0.0', displayName: { key: 'plugin.dnsRoute53.name', fallback: 'Amazon Route 53' },
  description: { key: 'plugin.dnsRoute53.description', fallback: 'Add and check the DNS records your apps need in Amazon Route 53.' },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  activation: { events: [] },
  ui: { translations: locales.map(locale => ({ locale, resourceId: `i18n-${locale.toLowerCase()}` })) },
  // Route 53's mark beside its name: Simple Icons 13.21.0 (CC0-1.0), brand purple #8C4FFF.
  brand: { iconResourceId: 'brand-icon' },
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' },
    ...Object.fromEntries(locales.map(locale => [`i18n-${locale.toLowerCase()}`,
      { kind: 'asset' as const, path: `assets/i18n/${locale}.json`, contentType: 'application/json' }])),
  },
  hostAccess: { required: [{ id: 'route53-api', capability: 'network',
    reason: 'Check the AWS access key, list hosted zones, and read and create the reviewed DNS records in Route 53.',
    scope: { targets: [{ kind: 'fixedOrigin', origin: ROUTE53_ORIGIN }], methods: ['GET', 'POST'] },
  }, { id: 'deploy.manage', capability: 'connectedAccounts', reason: 'Sign Route 53 requests with the selected AWS access key.',
    scope: { serviceRefs: [ROUTE53_ACCOUNT_ID], operations: ['use'], materializationKinds: ['environment'] },
  }], optional: [] },
  actions: dnsActions,
  connectedAccountDescriptors: { [ROUTE53_ACCOUNT_ID]: {
    declaration: { title: 'AWS', description: text('connectAws', 'Connect AWS to add DNS records in Route 53.'),
      authentication: { account: { artifactId: 'account-runtime', exportName: 'activateAccount' }, defaultModeId: 'keys', modes: [{
        id: 'keys', kind: 'manual', title: text('accessKey', 'Access key'), credentialOrigin: 'authentication', outcomeReconciliation: 'none',
        credentialFieldKeys: { accessKeyId: 'accessKeyId', secretAccessKey: 'secretAccessKey' },
        directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
        setup: { url: 'https://console.aws.amazon.com/iam/home#/users',
          checklist: [text('openIamUsers', 'Open [Users in AWS IAM] and choose or create a user for Happier.'),
            text('allowPermissions', 'Allow that user the permissions below.'),
            text('createAccessKey', 'Create an access key under Security credentials, then paste its ID and secret here.')],
          permissions: [{ feature: text('dnsRecords', 'DNS records'),
            items: ['route53:ListHostedZones', 'route53:ListResourceRecordSets', 'route53:ChangeResourceRecordSets', 'route53:GetChange'] }] },
        fields: [{ id: 'accessKeyId', title: text('accessKeyId', 'Access key ID'), schema: { type: 'string', minLength: 1 }, secret: true },
          { id: 'secretAccessKey', title: text('secretAccessKey', 'Secret access key'), schema: { type: 'string', minLength: 1 }, secret: true }],
      }] },
    }, runtime: route53Account, accountRuntime: { authentication: route53Account.authentication,
      testConnection: route53Account.testConnection, materialize: route53Account.materialize },
  } },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
export const activateAccount = plugin.activateAccount;
