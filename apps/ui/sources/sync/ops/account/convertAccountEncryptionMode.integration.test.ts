import { beforeEach, describe, expect, it, vi } from 'vitest';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { HappyError } from '@/utils/errors/errors';
import { sealSessionStoredContent } from '@happier-dev/sync-client';
import { resourceStoredContentContext } from '@/sync/encryption/resourceStoredContent';

const mocks = vi.hoisted(() => ({
    currentness: vi.fn(),
    request: vi.fn(),
    readInventory: vi.fn(),
    readDiscussions: vi.fn(),
    readReviewComments: vi.fn(),
}));

vi.mock('@/sync/api/account/accountSettingsRequest', () => ({
    captureAccountSettingsRequest: vi.fn(async () => ({
        scope: { accountId: 'account-1', serverId: 'server-1' },
        endpointUrl: 'https://home.example.test',
        target: { serverUrl: 'https://home.example.test', serverId: 'server-1' },
        request: mocks.request,
        signal: new AbortController().signal,
        isCurrent: () => true,
        prepareCredentialAdoption: () => {},
        dispose: () => {},
    })),
}));

vi.mock('@/sync/api/account/apiAccountEncryptionMode', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/api/account/apiAccountEncryptionMode')>(),
    fetchAccountEncryptionCurrentness: mocks.currentness,
}));

vi.mock('@/sync/encryption/scopedAccountEncryption', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/encryption/scopedAccountEncryption')>(),
    resolveScopedAccountEncryption: vi.fn(async () => ({
        decryptAutomationTemplateRaw: vi.fn(async () => null),
        readSavedSecretOwnerKeys: vi.fn(async () => []),
        decryptEncryptionKey: vi.fn(async () => new Uint8Array(32)),
    })),
    resolveKeptSavedSecretOwnerKeys: vi.fn(async () => []),
}));

vi.mock('@/sync/encryption/accountStorageContext', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/encryption/accountStorageContext')>(),
    resolveAccountScopedStorageContext: vi.fn(async () => ({
        mode: 'e2ee',
        material: { type: 'legacy', secret: new Uint8Array(32), contentRoot: new Uint8Array(32) },
        writePolicy: {},
        readPredecessorHistory: async () => null,
    })),
}));

vi.mock('@/sync/api/account/apiAccountEncryptionMigrate', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/api/account/apiAccountEncryptionMigrate')>(),
    readAccountEncryptionMigrationBlockers: vi.fn(async () => null),
    readAccountEncryptionMigrationPluginDataInventory: vi.fn(async () => ({ collections: [] })),
    migrateAccountEncryptionMode: vi.fn(),
}));

vi.mock('@/sync/ops/account/fetchAccountEncryptionMigrationAutomationsInventory', () => ({
    fetchAccountEncryptionMigrationAutomationsInventory: mocks.readInventory,
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionMigrationKvInventory', () => ({
    fetchAccountEncryptionMigrationKvInventory: vi.fn(async () => []),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionMigrationArtifactInventory', () => ({
    fetchAccountEncryptionMigrationArtifactInventory: vi.fn(async () => []),
}));
vi.mock('@/sync/ops/account/buildAccountEncryptionDiscussionsDirective', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/account/buildAccountEncryptionDiscussionsDirective')>(),
    fetchAccountEncryptionMigrationDiscussionInventory: mocks.readDiscussions,
}));
vi.mock('@/sync/engine/machines/syncMachines', () => ({
    fetchLiveOwnedMachineRows: vi.fn(async () => []),
}));
vi.mock('@/sync/api/automations/apiWorkflowRunStorage', () => ({
    readWorkflowRunFilmCapability: vi.fn(async () => false),
}));
vi.mock('@/sync/api/account/apiSavedSecretCatalog', () => ({
    readSavedSecretCatalog: vi.fn(async () => ({ ok: true, resources: [] })),
}));
vi.mock('@/sync/ops/account/buildAccountEncryptionPluginDataDirectives', () => ({
    buildAccountEncryptionPluginDataDirectives: vi.fn(async () => ({})),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionMigrationPrivateLabelInventory', () => ({
    fetchAccountEncryptionMigrationPrivateLabelInventory: vi.fn(async () => []),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionMigrationManagedMachinePresetsInventory', () => ({
    fetchAccountEncryptionMigrationManagedMachinePresetsInventory: vi.fn(async () => ({ presets: [], snapshots: [] })),
}));
vi.mock('@/sync/domains/reviews/comments/accountEncryptionMigrationApi', () => ({
    fetchReviewCommentAccountEncryptionMigrationInventory: mocks.readReviewComments,
}));
vi.mock('@/sync/ops/account/fetchSessionOrganizationAccountEncryptionMigrationInventory', () => ({
    fetchSessionOrganizationAccountEncryptionMigrationInventory: vi.fn(async () => ({ version: 0, folders: [], tags: [], labels: [] })),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionSessionDraftMigrationCandidates', () => ({
    fetchAccountEncryptionSessionDraftMigrationCandidates: vi.fn(async () => []),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionWorkspaceExecutionConfigMigrationCandidates', () => ({
    fetchAccountEncryptionWorkspaceExecutionConfigMigrationCandidates: vi.fn(async () => []),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionProjectTrustMigrationCandidates', () => ({
    fetchAccountEncryptionProjectTrustMigrationCandidates: vi.fn(async () => []),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionSessionFollowRulesMigrationCandidates', () => ({
    fetchAccountEncryptionSessionFollowRulesMigrationCandidates: vi.fn(async () => []),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionAuthoringMemoryMigrationCandidates', () => ({
    fetchAccountEncryptionAuthoringMemoryMigrationCandidates: vi.fn(async () => []),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionProjectRowsMigrationCandidates', () => ({
    fetchAccountEncryptionProjectRowsMigrationCandidates: vi.fn(async () => []),
}));
vi.mock('@/sync/api/account/apiProfileCatalog', () => ({
    readProfileCatalog: vi.fn(async () => ({ version: 1, rows: [] })),
}));
vi.mock('@/sync/api/account/apiPromptLibraryCatalog', () => ({
    readPromptLibraryCatalogProjection: vi.fn(async () => ({ catalog: { status: 'ready', rows: [] } })),
}));
vi.mock('@/sync/api/account/apiProviderCatalog', () => ({
    readProviderCatalog: vi.fn(async () => ({ status: 'ready', rows: [] })),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionProviderConnectionsMigrationCandidate', () => ({
    fetchAccountEncryptionProviderConnectionsMigrationCandidate: vi.fn(async () => undefined),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionAcpCatalogMigrationCandidate', () => ({
    fetchAccountEncryptionAcpCatalogMigrationCandidate: vi.fn(async () => undefined),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionMcpServerCatalogMigrationCandidate', () => ({
    fetchAccountEncryptionMcpServerCatalogMigrationCandidate: vi.fn(async () => undefined),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionConnectedAccountCatalogMigrationCandidates', () => ({
    fetchAccountEncryptionConnectedAccountCatalogMigrationCandidates: vi.fn(async () => ({})),
}));
vi.mock('@/sync/ops/account/fetchAccountEncryptionEntityCatalogMigrationCandidates', () => ({
    fetchAccountEncryptionEntityCatalogMigrationCandidates: vi.fn(async () => ({})),
}));
vi.mock('@/sync/api/auth/accountSecurity', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/api/auth/accountSecurity')>(),
    fetchAccountSecurity: vi.fn(async () => ({ password: { status: 'none' } })),
}));
vi.mock('@/sync/engine/settings/accountSettingsBaseline', () => ({
    readAccountSettingsBaseline: vi.fn(async () => ({ api: 'v2', content: null, version: 1, raw: {}, format: 'plain' })),
}));
vi.mock('@/sync/engine/settings/materializeSavedSecretResources', () => ({
    materializeSavedSecretResources: vi.fn(async () => ({ contents: new Map() })),
}));
vi.mock('@/sync/api/httpConditionalCache', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/api/httpConditionalCache')>(),
    readHttpConditionalTransportScope: vi.fn(() => undefined),
}));
vi.mock('@/sync/http/client', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/http/client')>(),
    createServerFetchAtEndpoint: vi.fn(() => mocks.request),
}));
vi.mock('@/sync/sync', () => ({
    sync: {
        reconfigureAuthoringMemoryForAccountMode: vi.fn(),
        reconfigureSessionDraftRepositoryForAccountMode: vi.fn(),
    },
}));
vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/server/serverProfiles')>(),
    getServerProfileById: vi.fn(() => undefined),
}));
vi.mock('@/sync/ops/connectedAccounts/connectedAccountBroker', () => ({
    inspectUiDeploymentBrokerCustody: vi.fn(() => ({ local: true })),
}));

vi.mock('@/sync/api/automations/apiAutomations', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/api/automations/apiAutomations')>(),
    listAutomationDefinitions: vi.fn(async () => ({ automations: [{ id: 'automation-1', name: 'Nightly cleanup' }] })),
}));

import { convertAccountEncryptionMode } from './convertAccountEncryptionMode';

const credentials = { token: 'token-1', secret: 'a'.repeat(43) } as const;
const persistCredentials: Parameters<typeof convertAccountEncryptionMode>[0]['persistCredentials'] =
    async () => ({ kind: 'completed' });
const settingsScope = { accountId: 'account-1', serverId: 'server-1' } as const;

const closedReviewComment = {
    structural: { v: 1, id: 'comment-1', accountId: 'account-1', projectId: 'project-1', bodyVersion: 1, author: { kind: 'user', userId: 'user-1' },
        state: 'open', flags: {}, dispositions: {}, threadId: 'comment-1', createdAt: 1, updatedAt: 1, serverRevision: 1,
        anchorIndex: { kind: 'file' }, editHistory: [], transitionHistory: [] },
    sensitiveSource: { v: 1, layout: 'canonical_v1', envelope: { t: 'encrypted', c: 'closed' } },
    events: [],
};

function setup() {
    mocks.readDiscussions.mockResolvedValue({ items: [] });
    mocks.readReviewComments.mockResolvedValue({ v: 1, items: [] });
    mocks.request.mockImplementation(async (path: string) => Response.json(
        path.startsWith('/v2/sessions') ? { sessions: [], hasNext: false, nextCursor: null }
            : { items: [], nextBeforeVersion: null },
    ));
    mocks.currentness.mockResolvedValue({
        mode: 'e2ee',
        version: 1,
        signingKeyFingerprint: null,
        contentKeyFingerprint: null,
    });
    mocks.readInventory.mockResolvedValue({
        templates: [{
            automationId: 'automation-1',
            expectedTemplateVersion: 1,
            templateCiphertext: 'damaged stored template',
            triggerDefinitionEnvelopes: [],
        }],
        runs: [],
        finishedRuns: undefined,
    });
}

describe('convertAccountEncryptionMode item-read failures', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setup();
    });

    it('names the unreadable automation from the conversion owner', async () => {
        await expect(convertAccountEncryptionMode({
            credentials,
            profile: profileDefaults,
            settingsScope,
            accountEncryptionMode: 'e2ee',
            toMode: 'plain',
            admitSettings: async () => {},
            persistCredentials,
        })).rejects.toMatchObject({
            name: 'HappyError',
            message: `Happier can't open the Automation “Nightly cleanup”, so your encryption setting didn't change. Delete it, then try again.`,
        });
    });

    it.each([
        ['one of your Review comments', async () => {
            mocks.readReviewComments.mockResolvedValue({ v: 1, items: [closedReviewComment] });
        }, `Happier can't open one of your Review comments, so your encryption setting didn't change. If you find one that doesn't open, delete it, then try again.`],
        ['the Discussion with an unreadable message', async () => {
            const opened = resourceStoredContentContext({ mode: 'e2ee', dataKey: new Uint8Array(32), dataEncryptionKey: 'key' });
            const title = opened && await sealSessionStoredContent(opened, { v: 1, title: 'Release plan', discussionId: 'discussion' });
            if (title?.status !== 'ready') throw new Error('Expected a sealed title');
            mocks.readDiscussions.mockResolvedValue({ items: [{ discussionId: 'discussion', titleContent: title.content, dataEncryptionKey: 'key',
                messages: [{ id: 'message', content: { t: 'encrypted', c: 'closed' } }],
                recipients: { discussionId: 'discussion', ownerAccountId: 'account-1', encryptionMode: 'e2ee', access: 'owner',
                    dataEncryptionKey: 'key', callerDataEncryptionKey: 'key', recipients: [] } }] });
        }, `Happier can't open the Discussion “Release plan”, so your encryption setting didn't change. Delete it, then try again.`],
    ])('names %s', async (_name, store, message) => {
        mocks.readInventory.mockResolvedValue({ templates: [], runs: [], finishedRuns: undefined });
        await store();
        await expect(convertAccountEncryptionMode({
            credentials,
            profile: profileDefaults,
            settingsScope,
            accountEncryptionMode: 'e2ee',
            toMode: 'plain',
            admitSettings: async () => {},
            persistCredentials,
        })).rejects.toMatchObject({ name: 'HappyError', message });
    });

    it('preserves a lost connection while looking up Sessions', async () => {
        const networkFailure = new TypeError('Network request failed');
        const readHome = mocks.request.getMockImplementation()!;
        mocks.request.mockImplementation(async (path: string, ...args: unknown[]) => {
            if (path.startsWith('/v2/sessions?')) throw networkFailure;
            return readHome(path, ...args);
        });

        await expect(convertAccountEncryptionMode({
            credentials,
            profile: profileDefaults,
            settingsScope,
            accountEncryptionMode: 'e2ee',
            toMode: 'plain',
            admitSettings: async () => {},
            persistCredentials,
        })).rejects.toBe(networkFailure);
    });

    it('passes a typed refusal through unchanged', async () => {
        const refusal = new HappyError('migration_inventory_changed', false, { code: 'migration_inventory_changed' });
        mocks.currentness.mockRejectedValue(refusal);

        await expect(convertAccountEncryptionMode({
            credentials,
            profile: profileDefaults,
            settingsScope,
            accountEncryptionMode: 'e2ee',
            toMode: 'plain',
            admitSettings: async () => {},
            persistCredentials,
        })).rejects.toBe(refusal);
    });
});
