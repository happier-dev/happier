import fastify from 'fastify';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { PLUGIN_COLLECTION_GET_HTTP_PATH_V1, PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1, PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1 } from '@happier-dev/protocol';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { readCurrentMountedAccountPluginExecutionSelection } from '@/plugins/runtime/accountPluginActivationSource';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { createHttpCollectionBoundary } from '@/plugins/runtime/context/accountPluginDataStorage.testkit';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';

import { CHANNEL_STATE_COLLECTION } from '../../../../../packages/plugins/channels/src/collections';
import { PLUGIN_MANIFEST as channels } from '../../../../../packages/plugins/channels/src/manifest';
import { GITHUB_PLUGIN } from '../../../../../packages/plugins/scm-github/src/manifest';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts';
import { GITHUB_FIXTURE_REPOSITORY_ID, GITHUB_PULL_REQUEST_RESPONSE, GITHUB_REPOSITORY_RESPONSE } from '../../../../../packages/plugins/scm-github/src/triage/__fixtures__/githubResponses';
import { encodeGithubTriageConfiguration, GITHUB_TRIAGE_ACCOUNT_SCOPE_V1 } from '../../../../../packages/plugins/scm-github/src/triage/configuration';
import { GITHUB_TRIAGE_ACTION_IDS_V1, GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 } from '../../../../../packages/plugins/scm-github/src/triage/contribution';
import { linkAccountGithubTriageSession } from '../../../../../packages/plugins/scm-github/src/triage/sessionRelations';
import { createStubGithubTransport, GITHUB_TEST_ACCOUNT } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubTriage.test-support';
import { executeExternalAction } from './executeExternalAction';

// The App runs GitHub's Account Action and sends its nested Channels Action to a computer.
// This compiles two authored Account runtimes before exercising that hop.
it('links a pull request when the App relays GitHub\'s nested Channels Action, and refuses another plugin', { timeout: 180_000 }, async () => {
    const accountId = 'pull-request-link-owner';
    const serverId = 'srv_pull-request-link';
    const serverApiUrl = 'http://pull-request-link.test';
    const sessionId = 'c222222222222222222222222';
    const machineId = 'machine-1';
    const github = GITHUB_PLUGIN.manifest;
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-pull-request-link-'));
    const app = fastify();
    const features = registerAccountHomeHttp(app, { accountId, serverId });
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: {
        ...createSessionNotificationContextFixture(sessionId), encryptionMode: 'plain', metadata: JSON.stringify({ path: happyHomeDir }),
    } }));
    app.get(`/v1/sessions/${sessionId}/messages`, async () => ({ messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
        publicationBlocked: false, externalShareableSnapshot: { turns: [], referencedUserRows: [] } }));
    // Home HTTP persistence is the boundary; the real Collection host keeps admission and row codecs.
    const channelState = createHttpCollectionBoundary(CHANNEL_STATE_COLLECTION.indexes, 'plain');
    for (const path of [PLUGIN_COLLECTION_GET_HTTP_PATH_V1, PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1, PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1]) {
        app.post(path, async request => (await channelState.http.post(`${serverApiUrl}${path}`, JSON.stringify(request.body))).data);
    }
    const artifact = (manifest: typeof channels | typeof github, dir: string, artifactId: string) => {
        const projectRoot = resolve(import.meta.dirname, '../../../../../packages/plugins', dir);
        return { manifest, projectRoot, entryPath: resolve(projectRoot, 'src/accountRuntime.ts'),
            artifactId, activateExport: 'activate', manifestExport: null };
    };
    const other = await registerAuthoredAccountActionRelease(app, accountId, { additional: [
        artifact(github, 'scm-github', 'github-account-runtime'), artifact(channels, 'channels', 'channels-account-runtime'),
    ] });
    await app.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: serverApiUrl });
    const fixture = await createAdmittedPluginRuntimeFixture({
        runtimeOptions: { pluginIds: [], resolveCurrentMachineId: () => machineId },
    });
    try {
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
            encryption: null, credentialProvenance: 'stored_session' } as const;
        const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
            happyHomeDir, serverId, serverApiUrl, serverIdentityId: serverId,
            resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }),
        });
        const readSelection = (pluginId: string) => readCurrentMountedAccountPluginExecutionSelection({
            pluginId, runtime: { credentials, serverHttpBaseUrl: serverApiUrl, isCurrent: async () => true },
        });
        /** The App's relay of one nested Action, with the calling Action's own provenance. */
        const relay = async (caller: Readonly<{ pluginId: string; localId: string }>, action: unknown, input: unknown) => {
            const selection = await readSelection(caller.pluginId);
            if (selection.kind !== 'available') throw new Error(`Expected the ${caller.pluginId} Account release`);
            const settled = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: ACTION_INVOKE_ACTION_ID_V1,
                envelope: { v: 1, requestId: `relay-${caller.pluginId}`, input: { action, input },
                    pluginInvocation: { kind: 'clientPluginAction', clientActionBinding: { pluginId: caller.pluginId,
                        contributionLocalId: caller.localId, occurrenceId: 'app-account-occurrence', sourceCustody: selection.sourceCustody } } },
                principal: { authority: 'present_user' }, currentMachineId: machineId, currentServerId: serverId, currentAccountId: accountId,
                resolveTarget: async () => ({ kind: 'machine', machineId }), executor,
                acquirePluginRuntimeRegistryLease: async () => {
                    const lease = fixture.controller.tryAcquireRuntimeRegistry();
                    if (!lease) throw new Error('Runtime unavailable');
                    return lease;
                },
                resolvePluginExecutionOriginContext: () => ({ serverIdentityId: serverId, machineId }),
                resolveAccountPluginExecutionSelection: readSelection,
            });
            if (settled.kind !== 'response' || settled.response.v !== 1) throw new Error(`Expected a relay response: ${JSON.stringify(settled)}`);
            return settled.response.execution;
        };
        const relayed: Array<Readonly<{ action: unknown; input: unknown }>> = [];
        const transport = createStubGithubTransport({
            respond: ({ url }) => {
                const path = new URL(url).pathname;
                if (path === `/repositories/${GITHUB_FIXTURE_REPOSITORY_ID}`) return { status: 200, body: GITHUB_REPOSITORY_RESPONSE };
                if (path === `/repositories/${GITHUB_FIXTURE_REPOSITORY_ID}/pulls/1284`) return { status: 200, body: GITHUB_PULL_REQUEST_RESPONSE };
                return undefined;
            },
            executeAction: async (action, input) => {
                relayed.push({ action, input });
                const execution = await relay({ pluginId: github.id, localId: GITHUB_TRIAGE_ACTION_IDS_V1.linkSession }, action, input);
                expect(execution, JSON.stringify(execution)).toMatchObject({ ok: true });
                return execution.ok ? execution.result : undefined;
            },
        });
        const configuration = encodeGithubTriageConfiguration(GITHUB_TRIAGE_ACCOUNT_SCOPE_V1);
        if (configuration === null) throw new Error('Invalid GitHub fixture configuration');
        await expect(linkAccountGithubTriageSession({ v: 1,
            instance: { v: 1, instance: { source: { pluginId: github.id, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 },
                sourceInstanceId: '00000001-1111-4111-8111-111111111111' },
            binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: GITHUB_TEST_ACCOUNT }, localInstanceKey: 'github.com',
            configuration: { v: 1, token: configuration }, locator: { v: 1, displayLabel: 'GitHub fixture' } },
            localRef: { kindId: 'pull-request', collisionScope: `github:${GITHUB_FIXTURE_REPOSITORY_ID}`, entryId: '1284' },
            sessionId, linked: true,
        }, { ...transport.context, invokedAtMs: 1 })).resolves.toEqual({ status: 'linked' });
        expect(channelState.retainedRowCount()).toBe(1);

        const otherAction = other.manifest.contributes.actions.find(action => action.execution.target === 'account');
        const write = relayed[0];
        if (!otherAction || !write) throw new Error('Expected another plugin\'s Account Action and the relayed link');
        await expect(relay({ pluginId: other.pluginId, localId: otherAction.id }, write.action, write.input))
            .resolves.toMatchObject({ ok: false, errorCode: 'channels_pr_link_caller_not_verified' });
        expect(channelState.retainedRowCount()).toBe(1);
    } finally {
        await fixture.dispose();
        restoreHttp();
        await app.close();
        resetActiveAccountSettingsSnapshotForTests();
        await rm(happyHomeDir, { recursive: true, force: true });
    }
});
