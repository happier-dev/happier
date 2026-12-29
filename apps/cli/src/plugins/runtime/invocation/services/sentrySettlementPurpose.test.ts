import { describe, expect, it, vi } from 'vitest';
import { projectConnectedAccountHostAccessScopes } from '@happier-dev/cli-common/connectedAccounts';
import { PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { QualifiedConnectedAccountPurposeBindingsV1, QualifiedConnectedAccountPurposeBindingTargetV1 } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginManifestV2Schema, resolvePluginContributionHostAccessRequestsV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { resolveRegistryConnectedAccountActionPurposeBindingSnapshot } from '@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
import { PLUGIN_MANIFEST } from '../../../../../../../packages/plugins/sentry/src/manifest';
import { SENTRY_ACTION_IDS, SENTRY_CONTRIBUTION_ID, SENTRY_ENTRY_KIND_ID, SENTRY_CONNECTED_ACCOUNT_ID, SENTRY_CONNECTED_ACCOUNT_PURPOSE, SENTRY_PLUGIN_ID } from '../../../../../../../packages/plugins/sentry/src/sentryContracts';
import { listSentryInstances } from '../../../../../../../packages/plugins/sentry/src/source/operations';
import { deriveSentryCollisionScope } from '../../../../../../../packages/plugins/sentry/src/instances/sentryCollisionScope';
import { resolveSentryIssue } from '../../../../../../../packages/plugins/sentry/src/source/writeOperations';
import type { SentrySourceContext } from '../../../../../../../packages/plugins/sentry/src/api/sentryApiClient';
import issueDetail from '../../../../../../../packages/plugins/sentry/src/fixtures/issueDetail.json';
import organizationsCloudPage from '../../../../../../../packages/plugins/sentry/src/fixtures/organizationsCloudPage.json';
import { DATABASE_CAPTURE_PLUGIN } from '../../../../../../../packages/plugins/telemetry/src/manifest';
import { SETTLE_INCIDENTS_LOCAL_ID } from '../../../../../../../packages/plugins/telemetry/src/regressionActionIds';
import { createStablePluginConnectedAccountsHost } from './connectedAccounts';
import type { PluginInvocationServicesSeed } from './types';
import { createUnavailablePluginServices } from './unavailable';

const manifest = PluginManifestV2Schema.parse(PLUGIN_MANIFEST);
const service = { pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_CONNECTED_ACCOUNT_ID };
const origin = new URL(organizationsCloudPage.request.url).origin;
const firstOrg = organizationsCloudPage.body[0]!;
const secondOrg = { ...firstOrg, id: '7702', slug: 'other-org' };
const primary = { service, accountId: 'primary' };
const secondary = { service, accountId: 'secondary' };

describe('deployment settlement through Sentry discovery custody', () => {
    it.each([
        { scenario: 'discovery selection alone', second: [], requester: 'owner', expected: 'applied', writeAs: 'primary' },
        { scenario: 'disjoint organizations across accounts', second: [secondOrg], requester: 'owner', expected: 'uncertain', writeAs: null },
        { scenario: 'the same organization across accounts', second: [firstOrg], requester: 'owner', expected: 'applied', writeAs: 'primary' },
        { scenario: 'overlapping organizations with one covering account', second: [firstOrg, secondOrg], requester: 'owner', expected: 'applied', writeAs: 'secondary' },
        { scenario: 'a different requester', second: [], requester: 'guest', expected: 'failed', writeAs: null },
    ])('$scenario gives $expected', async ({ second, requester, expected, writeAs }) => {
        const ownerAccountId = 'owner';
        const signal = new AbortController().signal;
        const accounts = second.length ? [primary, secondary] : [primary];
        const target = second.length ? { kind: 'group', service, groupId: 'sentry-group' } as const
            : { kind: 'account', account: primary } as const;
        const stored: QualifiedConnectedAccountPurposeBindingsV1 = { v: 1, bindings: [{
            purpose: { consumer: { pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_ACTION_IDS.listInstances },
                purpose: SENTRY_CONNECTED_ACCOUNT_PURPOSE },
            target,
        }] };
        const unexpected = async (): Promise<never> => { throw new Error('Settlement must not change the discovery selection'); };
        const projectTargetAccounts = vi.fn(async ({ target: admitted }: { target: QualifiedConnectedAccountPurposeBindingTargetV1 }) => ({
            status: 'complete' as const,
            accounts: ('account' in admitted ? [admitted.account] : accounts).map(account => ({
                account, displayName: account.accountId, state: 'connected' as const,
                connectedAccountOrigins: [origin], connectedAccountBases: [origin],
            })),
        }));
        const materializeAccount = vi.fn(async ({ account }: { account: typeof primary }) => ({
            kind: 'httpHeaders' as const, headers: { authorization: `Bearer fixture-${account.accountId}` },
        }));
        const owner = createConnectedAccountPurposeBindingOwner({
            credentialOwnerAccountId: ownerAccountId,
            store: { read: async () => stored, update: unexpected, subscribe: () => ({ dispose() {} }) },
            selectTarget: unexpected,
            resolveTarget: async admitted => admitted.kind === 'account'
                ? { account: admitted.account, displayName: admitted.account.accountId }
                : admitted.kind === 'group' ? { account: primary, displayName: 'Selected accounts',
                    group: { groupId: admitted.groupId, generation: 1 } } : null,
            projectTargetAccounts,
            assertTargetAccountMaterializable: async ({ target: admitted, account }) => {
                expect(('account' in admitted ? [admitted.account] : accounts).map(value => value.accountId)).toContain(account.accountId);
            },
            materializeAccount,
        });
        const connectedAccounts = createStablePluginConnectedAccountsHost(owner);
        const registry = createResolvedContributionRegistry(resolveBuiltInContributions({ pluginIds: [SENTRY_PLUGIN_ID] }));
        let issueStatus = issueDetail.body.status;
        const writes: string[] = [];
        const request: SentrySourceContext['services']['http']['request'] = async ({ url, method = 'GET', headers }) => {
            const credential = headers?.Authorization;
            if (credential !== 'Bearer fixture-primary' && credential !== 'Bearer fixture-secondary') throw new Error('Unselected Sentry account');
            const path = new URL(url).pathname;
            const respond = (status: number, body: unknown, responseHeaders: Record<string, string> = {}) => ({
                status, finalUrl: url, headers: responseHeaders, body: new TextEncoder().encode(JSON.stringify(body)),
            });
            if (path === '/api/0/organizations/') {
                return respond(200, credential === 'Bearer fixture-secondary' ? second : [firstOrg], organizationsCloudPage.headers);
            }
            if (path === `/api/0/organizations/${secondOrg.id}/issues/${issueDetail.body.id}/`) {
                return respond(404, { detail: 'Issue not found' });
            }
            expect(path).toBe(`/api/0/organizations/${firstOrg.id}/issues/${issueDetail.body.id}/`);
            if (method === 'PUT') {
                writes.push(credential);
                issueStatus = 'resolved';
            }
            return respond(200, { ...issueDetail.body, status: issueStatus });
        };
        let discoveryCalls = 0;
        const statusCalls: unknown[] = [];
        const issueRef = { source: { pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_CONTRIBUTION_ID },
            kindId: SENTRY_ENTRY_KIND_ID, collisionScope: deriveSentryCollisionScope({ deploymentOrigin: origin, organizationId: firstOrg.id }),
            entryId: issueDetail.body.id };
        const task = { id: 'incident', ownerAccountId, handoff: {
            deploymentId: 'deployment', sentryIssueRef: issueRef,
            prRef: { url: 'https://github.com/journey/app/pull/53' },
            deployTo: { environmentId: 'environment', projectSourceId: 'project' },
        } };
        // This seam dispatches the child. Registry mapping, exact lease, credential custody,
        // discovery and the provider write below all use production owners.
        const execute = async (id: string | { pluginId: string; localId: string }, value: unknown) => {
            if (id === 'tasks.internal.list') return { status: 'ok', todos: (value as { state: string }).state === 'completed' ? [task] : [] };
            if (typeof id === 'string') throw new Error(`Unexpected Task Action ${id}`);
            const { localId } = id;
            expect(id.pluginId).toBe(SENTRY_PLUGIN_ID);
            const qualifiedId = `${SENTRY_PLUGIN_ID}/actions/${localId}`;
            const declaration = manifest.contributes.actions.find(action => action.id === localId);
            if (!declaration) throw new Error(`Expected Sentry Action declaration for ${localId}`);
            const requests = resolvePluginContributionHostAccessRequestsV2({ manifest, pluginId: SENTRY_PLUGIN_ID,
                contribution: { family: 'actions', localId }, requestIds: declaration.hostAccess ?? [] });
            const scopes = projectConnectedAccountHostAccessScopes(SENTRY_PLUGIN_ID, requests);
            const snapshot = await resolveRegistryConnectedAccountActionPurposeBindingSnapshot({
                registry, qualifiedActionId: buildQualifiedPluginContributionKey(id), value, requesterAccountId: requester,
                actionFormConnectedAccounts: owner, signal, isCurrent: () => true,
            });
            if (!('purposes' in snapshot)) throw new PluginError({ code: snapshot.code });
            const lease = snapshot.purposes.length ? owner.activatePurposeBindings({
                ...snapshot,
                subject: { kind: 'operation', operationId: 'settlement', consumer: id, isCurrent: () => true },
            }) : undefined;
            const seed: PluginInvocationServicesSeed = {
                plugin: { id: SENTRY_PLUGIN_ID, version: manifest.version }, contribution: { id: localId, qualifiedId },
                occurrenceId: 'fixture', correlationId: 'settlement', surface: 'plugin',
                signal, retirementSignal: signal, isOccurrenceCurrent: () => true, admittedRequesterAccountId: requester,
            };
            const context: SentrySourceContext = { signal, requestId: seed.correlationId, services: {
                connectedAccounts: connectedAccounts.bind(seed, scopes, { exactPurposeBindingSubjectId: lease?.subjectId }),
                http: { ...createUnavailablePluginServices().http, request },
            } };
            try {
                if (localId === SENTRY_ACTION_IDS.listInstances) {
                    discoveryCalls++;
                    return await listSentryInstances(value, context);
                }
                expect(localId).toBe(SENTRY_ACTION_IDS.resolve);
                statusCalls.push(value);
                return await resolveSentryIssue(value, context);
            } finally { lease?.dispose(); }
        };
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { actions: { execute } as unknown as PluginServices['actions'] } });
        try {
            const result = host.invokeAction(SETTLE_INCIDENTS_LOCAL_ID, {
                environmentId: 'environment', projectSourceId: 'project', deploymentId: 'deployment', comparison: 'clean',
            });
            const incidents = [{ taskId: task.id, sentry: { kind: expected } }];
            if (expected === 'uncertain') {
                await expect(result).rejects.toMatchObject({ code: 'outcome_uncertain', retryable: true, details: { incidents } });
            } else if (expected === 'failed') {
                await expect(result).rejects.toMatchObject({
                    code: 'plugin_host_access_resource_not_selected', retryable: true, details: { incidents },
                });
            } else {
                await expect(result).resolves.toMatchObject({ incidents });
            }
            expect(discoveryCalls).toBe(requester === ownerAccountId ? 1 : 0);
            expect(writes).toEqual(writeAs ? [`Bearer fixture-${writeAs}`] : []);
            const status = { v: 1, issueRef, status: 'resolved' };
            expect(statusCalls).toEqual([
                status,
                ...(writeAs ? [{ ...status,
                    instance: { binding: { purpose: SENTRY_CONNECTED_ACCOUNT_PURPOSE, account: { service, accountId: writeAs } } },
                }] : []),
            ]);
            if (writeAs) expect(projectTargetAccounts.mock.calls.at(-1)?.[0].target).toEqual({
                kind: 'account', account: { service, accountId: writeAs },
            });
            if (requester !== ownerAccountId) expect(materializeAccount).not.toHaveBeenCalled();
        } finally { await host.dispose(); }
    });
});
