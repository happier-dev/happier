import { describe, expect, it } from 'vitest';
import { OWN_SERVER_DEPLOYMENT_TARGET_V1, OWN_SERVER_DEPLOYMENT_TARGET_SOURCE_V1, projectDeploymentSuggestionTargetsV1, selectDeploymentTargetTeardownAvailableV1, selectDeploymentTargetRemovalChoicesV1, deploymentTargetLinkRequiresTeardownV1 } from './deploymentTargetCatalog.js';
import { listDeploymentTargetsV1 } from './deploymentTargetCatalog.js';
import { DeploymentTargetContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';
import { checkDeploySuggestionV1 } from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';

it('preserves a contributed database engine while qualifying only executable references', () => {
    const closed = { type: 'object' as const, properties: {}, additionalProperties: false };
    const targets = listDeploymentTargetsV1([{
        pluginId: 'com.example.data', identity: { pluginId: 'com.example.data', localId: 'database' },
        definition: { id: 'database', role: 'data', title: 'Data', icon: 'server-outline', targetKind: 'example',
            targetSchema: closed, linkSchema: closed, nativeSelectorSchema: closed,
            dataV1: { database: { engineId: 'example-engine' }, projects: { list: 'projects' } } },
    }]);
    expect(targets.find(target => target.role === 'data')?.dataV1).toEqual({
        database: { engineId: 'example-engine' },
        projects: { list: { kind: 'plugin', resourceId: 'com.example.data/projects' } },
    });
});

it('carries the host repository source routes into the suggestion catalog', () => {
    const catalog = projectDeploymentSuggestionTargetsV1([OWN_SERVER_DEPLOYMENT_TARGET_V1]);
    expect(catalog.targets[0]?.sources).toEqual({ gitIntegration: ['github', 'gitlab', 'bitbucket', 'azure-devops'], upload: false });
});

it('carries a platform target\u2019s declared plans into the suggestion catalog unchanged (deploy auto-mode U3)', () => {
    const closed = { type: 'object' as const, properties: {}, additionalProperties: false };
    const plans = [{ id: 'free', title: 'Free', price: { amount: '0', currency: 'USD', unit: 'month' },
        facts: [{ label: 'Builds', value: '500 a month' }], source: { url: 'https://example.com/pricing', checkedAt: '2026-11-16' } }];
    const catalog = projectDeploymentSuggestionTargetsV1(listDeploymentTargetsV1([{
        pluginId: 'com.example.host', identity: { pluginId: 'com.example.host', localId: 'pages' },
        definition: { id: 'pages', role: 'runtime', title: 'Pages', icon: 'server-outline', targetKind: 'example',
            targetSchema: closed, linkSchema: closed, nativeSelectorSchema: closed, plans,
            actions: { inspect: 'inspect', link: 'link', deploy: 'deploy', observe: 'observe' } },
    }]));
    expect(catalog.targets.find(target => target.id === 'com.example.host/pages')?.plans).toEqual(plans);
    expect(catalog.targets.find(target => target.id === 'own-server')).not.toHaveProperty('plans');
});

it('hands the suggestion catalog plain words for plan texts that name a translation', () => {
    const closed = { type: 'object' as const, properties: {}, additionalProperties: false };
    const words = (fallback: string) => ({ key: `plugins.example.${fallback}`, fallback });
    const plan = (value: string) => ({ id: 'free', title: 'Free', facts: [{ label: words('Builds'), value: words(value) }],
        included: [words('Custom domains')], source: { url: 'https://example.com/pricing', checkedAt: '2026-11-16' } });
    const target = (value: string) => ({ id: 'pages', role: 'runtime' as const, title: 'Pages', icon: 'server-outline', targetKind: 'example',
        targetSchema: closed, linkSchema: closed, nativeSelectorSchema: closed, plans: [plan(value)],
        actions: { inspect: 'inspect', link: 'link', deploy: 'deploy', observe: 'observe' } });
    const catalog = projectDeploymentSuggestionTargetsV1(listDeploymentTargetsV1([{ pluginId: 'com.example.host',
        identity: { pluginId: 'com.example.host', localId: 'pages' }, definition: target('500 a month') }]));
    expect(catalog.targets.find(entry => entry.id === 'com.example.host/pages')?.plans).toMatchObject([
        { facts: [{ label: 'Builds', value: '500 a month' }], included: ['Custom domains'] }]);
    // A price hidden in a translated text is still a price.
    expect(DeploymentTargetContributionV1Schema.safeParse(target('500 a month')).success).toBe(true);
    expect(DeploymentTargetContributionV1Schema.safeParse(target('$5 a month')).success).toBe(false);
});

it('offers each managed database target as a store choice the suggestion check admits (deploy auto-mode, PLAN Facts)', () => {
    const closed = { type: 'object' as const, properties: {}, additionalProperties: false };
    const catalog = projectDeploymentSuggestionTargetsV1(listDeploymentTargetsV1([{
        pluginId: 'com.example.data', identity: { pluginId: 'com.example.data', localId: 'database' },
        definition: { id: 'database', role: 'data', title: 'Managed Postgres', icon: 'server-outline', targetKind: 'example',
            targetSchema: closed, linkSchema: closed, nativeSelectorSchema: closed, dataV1: { database: { engineId: 'postgresql' } } },
    }, {
        pluginId: 'com.example.files', identity: { pluginId: 'com.example.files', localId: 'bucket' },
        definition: { id: 'bucket', role: 'data', title: 'Files', icon: 'server-outline', targetKind: 'example',
            targetSchema: closed, linkSchema: closed, nativeSelectorSchema: closed },
    }]));
    // A data target that declares no database engine is not a store a recommendation can name.
    expect(catalog.stores).toEqual([{ id: 'com.example.data/database', engine: 'postgresql', title: 'Managed Postgres' }]);
    const recommendation = { source: { kind: 'scratch' }, targetId: 'own-server', title: 'Invoices app',
        why: 'Invoices need a server and a database.', whatToBuild: 'Invoices with a database',
        stack: { framework: 'node', output: 'server' }, data: { kind: 'store', storeId: 'com.example.data/database', engine: 'postgresql' },
        variables: [] };
    const checked = checkDeploySuggestionV1({ recommendations: [recommendation] }, { starters: [], apps: [], machines: [],
        forges: [{ providerKind: 'github', title: 'GitHub' }], ...catalog });
    expect(checked.dropped).toEqual([]);
    expect(checked.recommendations).toEqual([recommendation]);
});

it('offers provider delete only for Happier-created resources or created branches, never linked/adopted/legacy links', () => {
    const source = { kind: 'plugin', contribution: { pluginId: 'provider', localId: 'runtime' } } as const;
    const targets = [{ pluginId: 'provider', targetId: 'runtime', teardown: true as const }];
    const branchTargets = [{ pluginId: 'provider', targetId: 'runtime', teardown: true as const, branchTeardown: true as const }];
    expect(selectDeploymentTargetRemovalChoicesV1(source, targets)).toEqual({ choices: ['unlink'], defaultChoice: 'unlink' });
    expect(selectDeploymentTargetRemovalChoicesV1(source, targets, 'adopted')).toEqual({ choices: ['unlink'], defaultChoice: 'unlink' });
    expect(selectDeploymentTargetRemovalChoicesV1(source, targets, 'created')).toEqual({ choices: ['unlink', 'delete'], defaultChoice: 'delete' });
    expect(selectDeploymentTargetRemovalChoicesV1(source, [], 'created')).toEqual({ choices: ['unlink'], defaultChoice: 'unlink' });
    expect(selectDeploymentTargetRemovalChoicesV1(source, targets, 'createdBranch')).toEqual({ choices: ['unlink'], defaultChoice: 'unlink' });
    expect(selectDeploymentTargetRemovalChoicesV1(source, branchTargets, 'createdBranch')).toEqual({ choices: ['unlink', 'delete'], defaultChoice: 'delete' });
    expect(selectDeploymentTargetRemovalChoicesV1(OWN_SERVER_DEPLOYMENT_TARGET_SOURCE_V1, [])).toEqual({ choices: ['unlink', 'delete'], defaultChoice: 'unlink' });
});

describe('target teardown availability', () => {
    it('uses the declared role for the exact target while keeping native removal available', () => {
        const source = { kind: 'plugin', contribution: { pluginId: 'provider', localId: 'runtime' } } as const;
        expect(selectDeploymentTargetTeardownAvailableV1(source, [])).toBe(false);
        expect(selectDeploymentTargetTeardownAvailableV1(source, [{ pluginId: 'provider', targetId: 'runtime' }])).toBe(false);
        expect(selectDeploymentTargetTeardownAvailableV1(source,
            [{ pluginId: 'provider', targetId: 'other-runtime', teardown: true }])).toBe(false);
        expect(selectDeploymentTargetTeardownAvailableV1(source,
            [{ pluginId: 'other-provider', targetId: 'runtime', teardown: true }])).toBe(false);
        expect(selectDeploymentTargetTeardownAvailableV1(source,
            [{ pluginId: 'provider', targetId: 'runtime', teardown: true }])).toBe(true);
        expect(selectDeploymentTargetTeardownAvailableV1(OWN_SERVER_DEPLOYMENT_TARGET_SOURCE_V1, [])).toBe(true);
        expect(selectDeploymentTargetTeardownAvailableV1({ kind: 'host', id: 'unknown-host' }, [])).toBe(false);
        expect(selectDeploymentTargetTeardownAvailableV1(undefined, [])).toBe(true);
    });
});

describe('target disposition teardown requirement (DR4 D27)', () => {
    const freshOwnServerLink = {
        id: 'link-1', state: 'configured' as const, source: OWN_SERVER_DEPLOYMENT_TARGET_SOURCE_V1,
        targetKind: 'ownServer', activeDeploymentId: undefined, predecessorTargetLinkId: undefined,
        deletedAtMs: undefined, detachedAtMs: undefined,
    };

    it('requires teardown for a started-then-failed first deploy and allows direct removal for an unstarted failed first deploy', () => {
        expect(deploymentTargetLinkRequiresTeardownV1(freshOwnServerLink, { items: [], complete: true })).toBe(false);
        expect(deploymentTargetLinkRequiresTeardownV1(freshOwnServerLink, {
            items: [{ id: 'dep-1', targetLinkId: 'link-1', operation: 'deploy', state: 'failed', settledAtMs: 1002 }],
            complete: true,
        })).toBe(false);
        expect(deploymentTargetLinkRequiresTeardownV1(freshOwnServerLink, {
            items: [{ id: 'dep-1', targetLinkId: 'link-1', operation: 'deploy', state: 'failed', startedAtMs: 1001, settledAtMs: 1002 }],
            complete: true,
        })).toBe(true);
        expect(deploymentTargetLinkRequiresTeardownV1(freshOwnServerLink, {
            items: [
                { id: 'dep-2', targetLinkId: 'link-1', operation: 'deploy', state: 'failed', settledAtMs: 2002 },
                { id: 'dep-1', targetLinkId: 'link-1', operation: 'deploy', state: 'failed', settledAtMs: 1002 },
            ],
            complete: true,
        })).toBe(true);
        expect(deploymentTargetLinkRequiresTeardownV1({ ...freshOwnServerLink, activeDeploymentId: 'dep-live', state: 'deployed' }, {
            items: [], complete: true,
        })).toBe(true);
        // A succeeded teardown header does not carry machine/revision proof, so disposition fails closed.
        expect(deploymentTargetLinkRequiresTeardownV1(freshOwnServerLink, {
            items: [{ id: 'td-1', targetLinkId: 'link-1', operation: 'teardown', state: 'succeeded', startedAtMs: 1001, settledAtMs: 1002 }],
            complete: true,
        })).toBe(true);
    });

    it('discounts a predecessor that was already unlinked or detached, and only that', () => {
        const relinked = { ...freshOwnServerLink, predecessorTargetLinkId: 'link-0' };
        const history = { items: [{ id: 'dep-1', targetLinkId: 'link-1', operation: 'deploy' as const, state: 'failed' as const, settledAtMs: 1002 }], complete: true };
        const predecessor = { id: 'link-0', deletedAtMs: undefined, detachedAtMs: undefined };
        expect(deploymentTargetLinkRequiresTeardownV1(relinked, history, [relinked, { ...predecessor, deletedAtMs: 900 }])).toBe(false);
        expect(deploymentTargetLinkRequiresTeardownV1(relinked, history, [relinked, { ...predecessor, detachedAtMs: 900 }])).toBe(false);
        expect(deploymentTargetLinkRequiresTeardownV1(relinked, history, [relinked, predecessor])).toBe(true);
        expect(deploymentTargetLinkRequiresTeardownV1(relinked, history, [relinked])).toBe(true);
        expect(deploymentTargetLinkRequiresTeardownV1(relinked, { ...history, complete: false }, [relinked, { ...predecessor, deletedAtMs: 900 }])).toBe(true);
    });
});
