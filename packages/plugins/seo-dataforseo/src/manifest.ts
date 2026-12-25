import { definePlugin } from '@happier-dev/plugin-sdk';
import { seoChecksProtocol } from '@happier-dev/seo-protocol/v1';
import { dataForSeoAccountExecution, dataForSeoActions } from './actions.js';
import { DATAFORSEO_ACTION_IDS, DATAFORSEO_PLUGIN_ID } from './dataForSeoActionIds.js';
import { DATAFORSEO_CREDENTIAL_FIELDS, DATAFORSEO_MANUAL_MODE, dataForSeoAccountRuntime } from './account.js';
import { DATAFORSEO_ACCOUNT, DATAFORSEO_NETWORK, DATAFORSEO_ORIGIN, DATAFORSEO_PURPOSE } from './provider.js';

export { DATAFORSEO_PLUGIN_ID } from './dataForSeoActionIds.js';

export const plugin = definePlugin({
    id: DATAFORSEO_PLUGIN_ID,
    version: '0.0.0',
    displayName: 'DataForSEO',
    description: { key: 'bundledPlugins.seoDataforseo.description', fallback: 'Read keyword metrics, search results and backlinks with your DataForSEO credentials.' },
    brand: { iconResourceId: 'brand-icon' },
    resources: { 'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' } },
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
    ] },
    actions: dataForSeoActions,
    contributesTo: {
        'happier.seo': { checks: { 'keyword-enrichment': seoChecksProtocol.contribute({
            operations: {
                audit: seoChecksProtocol.operations.audit.bind(DATAFORSEO_ACTION_IDS.audit),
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
                        title: { key: 'bundledPlugins.seoDataforseo.text.dataforseoApiCredentials', fallback: 'DataForSEO API credentials' },
                        credentialOrigin: 'authentication',
                        outcomeReconciliation: 'none',
                        fields: DATAFORSEO_CREDENTIAL_FIELDS,
                        setup: {
                            url: 'https://app.dataforseo.com/api-access',
                            checklist: [{ key: 'bundledPlugins.seoDataforseo.text.openApiAccessInTheDataforseoDashboard', fallback: 'Open API Access in the DataForSEO dashboard.' }, { key: 'bundledPlugins.seoDataforseo.text.enterYourApiLoginAndApiPassword', fallback: 'Enter your API login and API password.' }],
                            createKeyTitle: { key: 'bundledPlugins.seoDataforseo.text.openDataforseoApiAccess', fallback: 'Open DataForSEO API Access' },
                        },
                    }],
                },
            },
            runtime: dataForSeoAccountRuntime,
            accountRuntime: { authentication: dataForSeoAccountRuntime.authentication, materialize: dataForSeoAccountRuntime.materialize },
        },
    },
    skills: { 'keyword-research': { directory: 'skills/keyword-research',
            description: { key: 'bundledPlugins.seoDataforseo.skills.keywordResearch', fallback: 'Use Search Console and DataForSEO to prioritize search opportunities for a product.' } } },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const { activate, activateAccount } = plugin;
