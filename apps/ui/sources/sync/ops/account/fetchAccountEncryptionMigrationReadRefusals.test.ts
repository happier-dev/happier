import { describe, expect, it } from 'vitest';

import { NOTIFICATION_CHANNELS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1, CONNECTED_PRESENTATION_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { REMOTE_HOST_ROWS_ROUTE_V1 } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';

import { PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE as storage } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createCompactSessionListFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import type { ServerFetch } from '@/sync/http/client';
import { HappyError } from '@/utils/errors/errors';

import { fetchAccountEncryptionAcpCatalogMigrationCandidate } from './fetchAccountEncryptionAcpCatalogMigrationCandidate';
import { fetchAccountEncryptionAuthoringMemoryMigrationCandidates } from './fetchAccountEncryptionAuthoringMemoryMigrationCandidates';
import { fetchAccountEncryptionConnectedAccountCatalogMigrationCandidates } from './fetchAccountEncryptionConnectedAccountCatalogMigrationCandidates';
import { fetchAccountEncryptionEntityCatalogMigrationCandidates } from './fetchAccountEncryptionEntityCatalogMigrationCandidates';
import { fetchAccountEncryptionMcpServerCatalogMigrationCandidate } from './fetchAccountEncryptionMcpServerCatalogMigrationCandidate';
import { fetchAccountEncryptionMigrationArtifactInventory } from './fetchAccountEncryptionMigrationArtifactInventory';
import { fetchAccountEncryptionMigrationKvInventory } from './fetchAccountEncryptionMigrationKvInventory';
import { fetchAccountEncryptionMigrationPrivateLabelInventory } from './fetchAccountEncryptionMigrationPrivateLabelInventory';
import { fetchAccountEncryptionMigrationSessionInventory } from './fetchAccountEncryptionMigrationSessionInventory';
import { fetchAccountEncryptionProjectRowsMigrationCandidates } from './fetchAccountEncryptionProjectRowsMigrationCandidates';
import { fetchAccountEncryptionProjectTrustMigrationCandidates } from './fetchAccountEncryptionProjectTrustMigrationCandidates';
import { fetchAccountEncryptionProviderConnectionsMigrationCandidate } from './fetchAccountEncryptionProviderConnectionsMigrationCandidate';
import { fetchAccountEncryptionSessionDraftMigrationCandidates } from './fetchAccountEncryptionSessionDraftMigrationCandidates';
import { fetchAccountEncryptionSessionFollowRulesMigrationCandidates } from './fetchAccountEncryptionSessionFollowRulesMigrationCandidates';
import { fetchAccountEncryptionWorkspaceExecutionConfigMigrationCandidates } from './fetchAccountEncryptionWorkspaceExecutionConfigMigrationCandidates';
import { fetchSessionOrganizationAccountEncryptionMigrationInventory } from './fetchSessionOrganizationAccountEncryptionMigrationInventory';

const credentials = { token: 'test-token' };
const scope = { scope: { serverId: 'home', accountId: 'account' }, isCurrent: () => true };
const assertCurrent = () => {};

const entityCatalog = async (target: string, request: ServerFetch) => fetchAccountEncryptionEntityCatalogMigrationCandidates({
    storage,
    capturedRequest: { isCurrent: scope.isCurrent, request: (path, init) =>
        path === target ? request(path, init) : Promise.resolve(Response.json({ status: 'absent' })) },
});

type RefusalCase = {
    name: string;
    status: number;
    code?: string;
    reply?: (init: ResponseInit) => Response;
    details?: Readonly<Record<string, string>>;
    read: (request: ServerFetch) => Promise<unknown>;
};

function readSessionSnapshots(request: ServerFetch) {
    return fetchAccountEncryptionMigrationSessionInventory({
        token: credentials.token,
        scope,
        request: createCompactSessionListFetchBoundary(async (path, init) => {
            if (path === '/v2/sessions/read-batch') return request(path, init);
            return Response.json({
                nextCursor: null,
                hasNext: false,
                sessions: path.startsWith('/v2/sessions/archived') ? [] : [{
                    id: 'owned-session', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1, archivedAt: null,
                    encryptionMode: 'plain', metadata: JSON.stringify({ v: 1 }), metadataVersion: 1, metadataLayoutVersion: 1,
                    ownerMetadata: { t: 'plain', v: { v: 1 } }, agentState: null, agentStateVersion: 0,
                    dataEncryptionKey: null, share: null,
                }],
            });
        }),
    });
}

const refusalCases: RefusalCase[] = [
    { name: 'Project rows', status: 400, code: 'invalid-params', read: request =>
        fetchAccountEncryptionProjectRowsMigrationCandidates({ storage, request }) },
    { name: 'Connected Account catalog', status: 500, code: 'internal', read: request =>
        fetchAccountEncryptionConnectedAccountCatalogMigrationCandidates({ storage, request }) },
    { name: 'Provider Connections', status: 404, read: request =>
        fetchAccountEncryptionProviderConnectionsMigrationCandidate({ storage, request }) },
    { name: 'Artifacts', status: 500, read: request =>
        fetchAccountEncryptionMigrationArtifactInventory({ credentials, encryptionMode: 'plain', request, scope }) },
    { name: 'private labels', status: 403, code: 'present_user_required', read: request =>
        fetchAccountEncryptionMigrationPrivateLabelInventory({ request, scope }) },
    { name: 'ACP catalog', status: 500, code: 'internal', read: request =>
        fetchAccountEncryptionAcpCatalogMigrationCandidate({ storage, request, assertCurrent }) },
    { name: 'MCP catalog', status: 500, code: 'internal', read: request =>
        fetchAccountEncryptionMcpServerCatalogMigrationCandidate({ storage, request }) },
    { name: 'Authoring Memory', status: 503, code: 'authoring_memory_storage_unavailable', read: request =>
        fetchAccountEncryptionAuthoringMemoryMigrationCandidates({ storage, request }) },
    ...[
        ['Remote Hosts', REMOTE_HOST_ROWS_ROUTE_V1],
        ['Notification Channels', NOTIFICATION_CHANNELS_ROUTE_V1],
        ['Connected presentation', CONNECTED_PRESENTATION_ROWS_ROUTE_V1],
        ['Connected acknowledgements', CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1],
    ].map(([name, path]): RefusalCase => ({
        name: name!, status: 500, code: 'internal', read: request => entityCatalog(path!, request),
    })),
    { name: 'Project Trust', status: 503, code: 'project_trust_storage_unavailable', details: { reason: 'account-mode-mismatch' }, read: request =>
        fetchAccountEncryptionProjectTrustMigrationCandidates({ storage, request }) },
    { name: 'Session Drafts', status: 500, code: 'internal', read: request =>
        fetchAccountEncryptionSessionDraftMigrationCandidates({ storage, request, assertCurrent }) },
    { name: 'Session Follow Rules', status: 403, code: 'present_user_required', read: request =>
        fetchAccountEncryptionSessionFollowRulesMigrationCandidates({ storage, request, assertCurrent }) },
    { name: 'Session Organization', status: 403, code: 'present_user_required', read: request =>
        fetchSessionOrganizationAccountEncryptionMigrationInventory({ request, includeFollowRules: true }) },
    { name: 'Session Organization Follow Rules', status: 409, code: 'account_mode_mismatch', read: request =>
        fetchSessionOrganizationAccountEncryptionMigrationInventory({ request, includeFollowRules: true }) },
    { name: 'Session Inventory', status: 500, code: 'internal', read: request =>
        fetchAccountEncryptionMigrationSessionInventory({ token: credentials.token, request, scope }) },
    { name: 'Session Inventory snapshot batch', status: 500, code: 'internal', read: readSessionSnapshots },
    { name: 'Session Inventory snapshot item', status: 403, code: 'team_authentication_required', read: readSessionSnapshots,
        reply: ({ headers }) => Response.json({
            results: [{ sessionId: 'owned-session', detail: { status: 403, body: { error: 'team_authentication_required' } } }],
        }, { headers }) },
    { name: 'Workspace JSON KV', status: 500, code: 'internal', read: request =>
        fetchAccountEncryptionMigrationKvInventory({ namespace: 'workspace', request, credentials, scope }) },
    { name: 'Workspace Execution Config', status: 503, code: 'workspace_execution_config_storage_unavailable', read: request =>
        fetchAccountEncryptionWorkspaceExecutionConfigMigrationCandidates({ storage, request }) },
];

describe('encryption migration inventory HTTP answers', () => {
    it.each(refusalCases)('keeps the Home refusal for $name', async ({ status, code, details, read, reply }) => {
        const requestId = 'home-census-request';
        const init = { status, headers: { 'x-request-id': requestId } };
        const request = async () => reply?.(init) ?? (code ? Response.json({ error: code, ...details }, init) : new Response(null, init));

        const result = await read(request).catch((error: unknown) => error);

        expect(result).toBeInstanceOf(HappyError);
        expect(result).toMatchObject({ status, code, requestId });
        expect((result as HappyError).message).not.toContain('Encryption opt-out');
    });

    it.each([
        { name: 'Provider Connections', read: fetchAccountEncryptionProviderConnectionsMigrationCandidate, expected: undefined },
        { name: 'ACP catalog', read: fetchAccountEncryptionAcpCatalogMigrationCandidate, expected: undefined },
        { name: 'MCP catalog', read: fetchAccountEncryptionMcpServerCatalogMigrationCandidate, expected: undefined },
        { name: 'Connected Account catalog', read: fetchAccountEncryptionConnectedAccountCatalogMigrationCandidates, expected: {} },
    ])('accepts a genuinely absent $name row', async ({ read, expected }) => {
        const request = async () => Response.json({ status: 'absent' });
        await expect(read({ storage, request, assertCurrent })).resolves.toEqual(expected);
    });
});
