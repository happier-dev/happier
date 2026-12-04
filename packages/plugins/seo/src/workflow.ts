import type { PluginWorkflowContributionV1 } from '@happier-dev/plugin-sdk';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/plugin-sdk/events';
import { SEO_ACTION_IDS, seoActionId } from './seoActionIds.js';

export const CRAWL_AFTER_DEPLOY = 'crawl-after-deploy';
const event = (field: string) => ({ kind: 'trigger_event' as const, event: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded, path: [field] });
const input = (name: string) => ({ kind: 'input' as const, name });
const literal = (value: string | number) => ({ kind: 'literal' as const, value });
export const crawlAfterDeploy: Omit<PluginWorkflowContributionV1, 'id'> = {
    title: 'Crawl a site after a deploy',
    description: 'Compare the site with the previous successful crawl and notify on critical regressions.',
    definition: {
        version: 1, defaults: {},
        inputs: [
            { name: 'siteId', valueType: 'string', required: true },
            { name: 'environmentId', valueType: 'string', required: true },
        ],
        blocks: [{
            kind: 'if', id: 'deploy', name: 'After a successful deploy',
            when: { kind: 'all', conditions: [
                { kind: 'compare', operator: 'eq', left: event('operation'), right: literal('deploy') },
                { kind: 'compare', operator: 'eq', left: event('environmentId'), right: input('environmentId') },
            ] },
            then: [{ kind: 'action', id: 'crawl', name: 'Crawl the site', actionId: seoActionId(SEO_ACTION_IDS.crawlRun),
                input: { siteId: input('siteId'), deploymentId: event('deploymentId'), receiptRevision: event('receiptRevision'), deploymentObservedAt: event('observedAt') } },
            ], otherwise: [],
        }],
    },
};

export const dailySearchSync: PluginWorkflowContributionV1['definition'] = {
    version: 1, defaults: {},
    inputs: [
        { name: 'siteId', valueType: 'string', required: true },
        { name: 'connectedAccount', valueType: 'json', required: true },
    ],
    blocks: [{ kind: 'action', id: 'sync', name: 'Sync Search Console', actionId: seoActionId(SEO_ACTION_IDS.gscSync),
        input: { siteId: input('siteId'), connectedAccount: input('connectedAccount') } }],
};
