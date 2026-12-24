import type { PluginWorkflowContributionV1 } from '@happier-dev/plugin-sdk';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/plugin-sdk/events';
import { SEO_ACTION_IDS, seoActionId } from './seoActionIds.js';

export const CRAWL_AFTER_DEPLOY = 'crawl-after-deploy';
const event = (field: string) => ({ kind: 'trigger_event' as const, event: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded, path: [field] });
const input = (name: string) => ({ kind: 'input' as const, name });
const literal = (value: string | number | boolean) => ({ kind: 'literal' as const, value });
export const crawlAfterDeploy: Omit<PluginWorkflowContributionV1, 'id'> = {
    title: { key: 'bundledPlugins.seo.workflows.crawlAfterDeploy.title', fallback: 'Crawl a site after a deploy' },
    description: { key: 'bundledPlugins.seo.workflows.crawlAfterDeploy.description', fallback: 'Compare the site with the previous successful crawl and notify on critical regressions.' },
    definition: {
        version: 1, defaults: {},
        inputs: [
            { name: 'siteId', valueType: 'string', required: true },
            { name: 'serverId', valueType: 'string', required: false },
            { name: 'environmentId', valueType: 'string', required: true },
            { name: 'indexNowEnabled', valueType: 'boolean', required: false },
        ],
        blocks: [{
            kind: 'if', id: 'deploy', name: 'After a successful deploy',
            when: { kind: 'all', conditions: [
                { kind: 'compare', operator: 'eq', left: event('operation'), right: literal('deploy') },
                { kind: 'compare', operator: 'eq', left: event('environmentId'), right: input('environmentId') },
            ] },
            then: [{ kind: 'action', id: 'crawl', name: 'Crawl the site', actionId: seoActionId(SEO_ACTION_IDS.crawlRun),
                input: { siteId: input('siteId'), deploymentId: event('deploymentId'), receiptRevision: event('receiptRevision'), deploymentObservedAt: event('observedAt') } },
                { kind: 'if', id: 'indexnow-enabled', name: 'After a successful crawl with IndexNow enabled',
                    when: { kind: 'all', conditions: [
                        { kind: 'compare', operator: 'eq', left: input('indexNowEnabled'), right: literal(true) },
                        { kind: 'compare', operator: 'eq', left: { kind: 'result', producer: { blockId: 'crawl', scope: { kind: 'current' } },
                            path: ['state'] }, right: literal('succeeded') },
                    ] },
                    then: [{ kind: 'action', id: 'indexnow', name: 'Submit the changed URLs', actionId: seoActionId(SEO_ACTION_IDS.indexNowSubmit),
                        input: { siteId: input('siteId'), deploymentId: event('deploymentId'), receiptRevision: event('receiptRevision') } }],
                    otherwise: [],
                },
            ], otherwise: [],
        }],
    },
};

export const SEO_DEPLOY_IMPACT_LEARNING = 'seo-deploy-impact-learning';
export const deployImpactLearning: Omit<PluginWorkflowContributionV1, 'id'> = {
    title: { key: 'bundledPlugins.seo.workflows.seoDeployImpactLearning.title', fallback: 'Learn from recent SEO deployments' },
    description: { key: 'bundledPlugins.seo.workflows.seoDeployImpactLearning.description', fallback: 'Review changed pages 14 to 28 days after deployment and save editable takeaways.' },
    definition: {
        version: 1, defaults: {}, inputs: [
            { name: 'siteId', valueType: 'string', required: true },
            { name: 'connectedAccount', valueType: 'json', required: false, default: null,
                description: 'Optional Search Console Connected Account for the selected site.' },
        ],
        blocks: [{ kind: 'action', id: 'learn', name: 'Write deploy takeaways', actionId: seoActionId(SEO_ACTION_IDS.deployLearning),
            input: { siteId: input('siteId'), connectedAccount: input('connectedAccount') } }],
        finalOutput: { kind: 'result', producer: { blockId: 'learn', scope: { kind: 'current' } }, path: [] },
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
