import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { FeaturesResponseSchema, type AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';
import type { StoredCredentials } from '@/persistence';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import type { HostExternalSessionsAuthorService } from '@/session/external/privateContract';
import {
    createPluginSessionsInventory,
    type PluginSessionHandleCapabilities,
} from '@/session/services/pluginSessionsInventory';
import { resolveManifestHostAccessRequestsForQualifiedContribution } from './manifestRequests';
import { createPluginInvocationHostPolicyResolver } from './resolve';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/triage/src/manifest';
import {
    TRIAGE_PREPARE_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
    TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1,
} from '../../../../../../packages/plugins/triage/src/actions/entrySessionProtocol';
import {
    createTriagePullRequestReviewActionTestkit,
    registeredTriageActionHandler,
    TESTKIT_SELECTED_WORKSPACE,
} from '../../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support';

const SERVER_ID = 'srv_bound_home';

const credentials = {
    token: 'account-token',
    encryption: null,
} satisfies StoredCredentials;

const plainAccountEncryptionCurrentness = Object.freeze(
    createAccountEncryptionCurrentnessFixture({ version: 1, updatedAt: 1 }),
) satisfies AccountEncryptionCurrentnessResponse;

function createSessionRecord(id: string): RawSessionRecord {
    return {
        id,
        seq: 1,
        createdAt: 10,
        updatedAt: 20,
        active: true,
        activeAt: 15,
        archivedAt: null,
        encryptionMode: 'plain',
        metadata: JSON.stringify({
            machineId: TESTKIT_SELECTED_WORKSPACE.machineId,
            projectId: 'project-a',
            summary: { text: `Title ${id}` },
            flavor: 'claude',
        }),
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        dataEncryptionKey: null,
    };
}

function createFailClosedSessionsServiceForAction(actionLocalId: string, signal: AbortSignal) {
    const qualifiedId = `${PLUGIN_MANIFEST.id}/actions/${actionLocalId}`;
    const hostAccessRequests = resolveManifestHostAccessRequestsForQualifiedContribution({
        manifest: PLUGIN_MANIFEST,
        pluginId: PLUGIN_MANIFEST.id,
        contribution: { id: actionLocalId, qualifiedId },
    });
    expect(hostAccessRequests).not.toBeNull();

    const policy = createPluginInvocationHostPolicyResolver()(
        { pluginId: PLUGIN_MANIFEST.id, occurrenceId: 'occ-1', qualifiedId },
        { hostAccessRequests: hostAccessRequests ?? [], surface: 'cli', signal },
    );

    const unavailable = Object.freeze({ status: 'unavailable' as const, code: 'test_unavailable' });
    const external = Object.freeze({
        capabilities: async () => Object.freeze({
            list: unavailable,
            attach: unavailable,
            takeover: unavailable,
            transcript: unavailable,
            follow: unavailable,
        }),
        list: vi.fn(async () => ({ items: [], nextCursor: null })),
        closeList: async () => {},
        attach: vi.fn(async () => { throw new Error('test_unavailable'); }),
        readTranscript: vi.fn(async () => { throw new Error('test_unavailable'); }),
        followTranscript: vi.fn(async () => ({ status: 'unavailable' as const, code: 'test_unavailable' })),
        takeover: vi.fn(async () => { throw new Error('test_unavailable'); }),
    }) satisfies HostExternalSessionsAuthorService;

    const unavailableSystemRecords = Object.freeze({
        async listSystemRecords() { throw new Error('test_system_records_not_used'); },
        async upsertSystemRecord() { throw new Error('test_system_records_not_used'); },
        async readSystemRecord() { throw new Error('test_system_records_not_used'); },
        async deleteSystemRecord() { throw new Error('test_system_records_not_used'); },
    }) satisfies Pick<
        PluginSessionHandleCapabilities,
        'listSystemRecords' | 'upsertSystemRecord' | 'readSystemRecord' | 'deleteSystemRecord'
    >;

    const features = {
        status: 'ready' as const,
        features: FeaturesResponseSchema.parse({
            features: {},
            capabilities: { serverIdentity: { serverIdentityId: SERVER_ID } },
        }),
    };

    const sessions = createPluginSessionsInventory({
        credentials,
        currentSessionId: null,
        resolveServerFeaturesSnapshot: () => features,
        serverUrl: 'http://127.0.0.1:43123',
        isCurrent: () => true,
        readStoragePolicy: async () => 'optional',
        readAccountEncryptionCurrentness: async () => plainAccountEncryptionCurrentness,
        fetchPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
        fetchById: async ({ sessionId }) => (sessionId === 'session-a' ? createSessionRecord(sessionId) : null),
        createHandleCapabilities: () => unavailableSystemRecords,
        external,
        executeMessageAction: async ({ request }) => ({
            status: 'accepted' as const,
            localId: `plugin-input-v1:${request.idempotencyKey}`,
        }),
        signal,
        sessionScopes: policy.serviceBinding.sessionScopes ?? Object.freeze([]),
    });

    return { policy, sessions };
}

describe('Triage manual pull request review preparation Session HostAccess', () => {
    it('authorizes manual pull request review preparation with minimal read-only Session HostAccess', async () => {
        const harness = await createTriagePullRequestReviewActionTestkit({
            manualCheckout: { repository: 'example/repository', localHome: true },
        });
        const input = await harness.resolveManualInput();
        const signal = harness.context.signal ?? new AbortController().signal;
        const { policy, sessions } = createFailClosedSessionsServiceForAction(
            TRIAGE_PREPARE_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1,
            signal,
        );

        expect(policy.serviceBinding.sessionScopes).toEqual([{ access: ['read'] }]);

        const context = {
            ...harness.context,
            services: {
                ...harness.context.services,
                sessions,
            },
        } as unknown as PluginInvocationContext;

        const result = await registeredTriageActionHandler(TRIAGE_PREPARE_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1)(
            input,
            context,
        );
        expect(result).toMatchObject({
            v: 1,
            status: 'prepared',
            review: {
                workspace: {
                    serverId: SERVER_ID,
                    machineId: TESTKIT_SELECTED_WORKSPACE.machineId,
                    rootPath: TESTKIT_SELECTED_WORKSPACE.rootPath,
                },
            },
        });
    });

    it('fails closed when an action without a declared Session grant attempts manual review preparation', async () => {
        const harness = await createTriagePullRequestReviewActionTestkit({
            manualCheckout: { repository: 'example/repository', localHome: true },
        });
        const input = await harness.resolveManualInput();
        const signal = harness.context.signal ?? new AbortController().signal;
        const { policy, sessions } = createFailClosedSessionsServiceForAction(
            TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1,
            signal,
        );

        expect(policy.serviceBinding.sessionScopes).toEqual([]);

        const context = {
            ...harness.context,
            services: {
                ...harness.context.services,
                sessions,
            },
        } as unknown as PluginInvocationContext;

        await expect(
            registeredTriageActionHandler(TRIAGE_PREPARE_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1)(input, context),
        ).rejects.toMatchObject({
            code: 'plugin_session_scope_unavailable',
        });
    });
});
