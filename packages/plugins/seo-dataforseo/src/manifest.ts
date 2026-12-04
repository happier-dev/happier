import { definePlugin } from '@happier-dev/plugin-sdk';
import { seoChecksProtocol } from '@happier-dev/plugins-seo/checks';
import { dataForSeoAccountExecution, dataForSeoActions } from './actions.js';
import { DATAFORSEO_ACTION_IDS, DATAFORSEO_PLUGIN_ID } from './dataForSeoActionIds.js';
import { DATAFORSEO_CREDENTIAL_FIELDS, DATAFORSEO_MANUAL_MODE, dataForSeoAccountRuntime } from './account.js';
import { DATAFORSEO_ACCOUNT, DATAFORSEO_AUDIT_PURPOSE, DATAFORSEO_NETWORK, DATAFORSEO_ORIGIN, DATAFORSEO_PURPOSE } from './provider.js';

export { DATAFORSEO_PLUGIN_ID } from './dataForSeoActionIds.js';

export const plugin = definePlugin({
    id: DATAFORSEO_PLUGIN_ID,
    version: '0.0.0',
    displayName: 'DataForSEO',
    description: 'Read keyword metrics, search results and backlinks with your DataForSEO credentials.',
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    activation: { events: [] },
    hostAccess: { required: [
        {
            id: DATAFORSEO_NETWORK,
            capability: 'network',
            reason: 'Read DataForSEO research data and confirm credentials.',
            scope: { targets: [{ kind: 'fixedOrigin', origin: DATAFORSEO_ORIGIN }], methods: ['GET', 'POST'] },
        },
        {
            id: DATAFORSEO_PURPOSE,
            capability: 'connectedAccounts',
            reason: 'Use only the DataForSEO account selected for the requested read.',
            scope: { serviceRefs: [DATAFORSEO_ACCOUNT], operations: ['select', 'use'], materializationKinds: ['httpHeaders'] },
        },
        {
            id: DATAFORSEO_AUDIT_PURPOSE,
            capability: 'connectedAccounts',
            reason: 'Enable billed DataForSEO keyword enrichment in SEO site audits using a separately selected account.',
            scope: { serviceRefs: [DATAFORSEO_ACCOUNT], operations: ['use'], materializationKinds: ['httpHeaders'] },
        },
    ] },
    actions: dataForSeoActions,
    contributesTo: {
        'happier.seo': { checks: { 'keyword-enrichment': seoChecksProtocol.contribute({
            operations: {
                audit: seoChecksProtocol.operations.audit.bind(DATAFORSEO_ACTION_IDS.audit),
                keywordMetric: seoChecksProtocol.operations.keywordMetric.bind(DATAFORSEO_ACTION_IDS.keywordMetricForSeo),
            },
        }) } },
    },
    connectedAccountDescriptors: {
        [DATAFORSEO_ACCOUNT]: {
            declaration: {
                title: 'DataForSEO',
                authentication: {
                    account: dataForSeoAccountExecution.account,
                    defaultModeId: DATAFORSEO_MANUAL_MODE,
                    modes: [{
                        id: DATAFORSEO_MANUAL_MODE,
                        kind: 'manual',
                        title: 'DataForSEO API credentials',
                        credentialOrigin: 'authentication',
                        outcomeReconciliation: 'none',
                        fields: DATAFORSEO_CREDENTIAL_FIELDS,
                        setup: {
                            url: 'https://app.dataforseo.com/api-access',
                            checklist: ['Open API Access in the DataForSEO dashboard.', 'Enter your API login and API password.'],
                            createKeyTitle: 'Open DataForSEO API Access',
                        },
                    }],
                },
            },
            runtime: dataForSeoAccountRuntime,
            accountRuntime: { authentication: dataForSeoAccountRuntime.authentication, materialize: dataForSeoAccountRuntime.materialize },
        },
    },
    skills: { 'keyword-research': { directory: 'skills/keyword-research' } },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const { activate, activateAccount } = plugin;
