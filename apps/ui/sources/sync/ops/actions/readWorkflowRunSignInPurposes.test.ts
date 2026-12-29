import { afterEach, beforeEach, expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealRunStartChoicesReceiptV1 } from '@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
    ProviderConnectionsCatalogV1Schema, sealProviderConnectionsContentV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { t } from '@/text';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('./actionAccountContext');
const { readWorkflowRunSignInPurposes } = await import('./readWorkflowRunSignInPurposes');
const { storage } = await import('@/sync/domains/state/storage');

const accountId = 'requester';
const serverIdentityId = 'srv_home';
const machineId = 'shared-computer';
const installationId = 'shared-installation';
const connectionId = 'pc_writer';
const savedKey = formatSharedSavedSecretRefV1('11111111-1111-4111-8111-111111111111');
const codex = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const writerModel = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'writer-model' };
const providers = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    connections: [{ v: 1, id: connectionId, source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
        role: 'named', displayName: 'Writer connection', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
    machineGrants: [{ v: 1, connectionId, machineId, connectionSecurityFingerprint: 'connection', endpointSetFingerprint: 'endpoints', confirmedAt: 1 }],
    secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: savedKey } } },
});
const plain = (value: unknown) => ({ body: { status: 'present', revision: 1, content: { t: 'plain', v: value } } });
let serverId: string;

async function addHome(secret?: Uint8Array) {
    const credentials = secret ? { token: createAccountTokenForTests(accountId), secret: encodeBase64(secret, 'base64url') } : undefined;
    serverId = await homes.addHome({ name: 'Shared computer Home', serverUrl: 'https://shared-computer.test', serverIdentityId, accountId,
        currentAccount: true, ...(credentials ? { accountEncryptionMode: 'e2ee' as const, credentials } : {}) });
    homes.answer(serverId, PROMPT_LIBRARY_ROWS_ROUTE_V1, { body: { status: 'listed', rows: [] } });
    homes.answer(serverId, 'GET /v1/account/entity-rows/mcp', { body: { status: 'absent' } });
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
    if (!credentials) homes.answer(serverId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {} } } });
    const machine = createMachineFixture({ id: machineId, installationId });
    storage.setState({ machines: { [machineId]: machine }, machineListByServerId: { [serverId]: [machine] } });
    return credentials;
}

async function readNames(source: unknown) {
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const request = WorkflowRunStartRequestV1Schema.parse({ runId: '3dd1f1f0-6d5a-4f0c-9d62-0f3f7a1c2b3d', source });
        return await readWorkflowRunSignInPurposes(account, request, { machineId, directory: null });
    } finally { account.dispose(); }
}

beforeEach(async () => { await homes.reset(); });
afterEach(async () => {
    // The names come from what is saved about a key, never from the key.
    expect(homes.requests.filter(({ path }) => path.includes('/saved-secrets/resources/materials'))).toEqual([]);
    await homes.reset();
});

const libraryRow = (key: string, value: object) => () => homes.answer(serverId, PROMPT_LIBRARY_ROWS_ROUTE_V1, { body: { status: 'listed',
    rows: [{ key, revision: 1, content: { t: 'plain', v: { key, value } } }] } });
const reach = { enabled: true, target: { t: 'allMachines' as const }, createdAt: 1, updatedAt: 1 };

it.each([
    { goesAlong: 'a Provider key', defaults: { modelSelection: { v: 1, ref: writerModel, updatedAt: 1 } }, names: () => ['Writer connection'],
        save: () => homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, plain(providers)) },
    { goesAlong: 'Skills', names: () => [t('capabilities.notice.openSkills')],
        save: libraryRow('skill-rules', { v: 1, rules: [{ ...reach, id: 'own-skill-on', skillId: 'own-skill' }] }) },
    { goesAlong: 'MCP servers', names: () => [t('capabilities.notice.openMcp')],
        save: () => homes.answer(serverId, 'GET /v1/account/entity-rows/mcp', plain({ v: 1, servers: [{ id: 'docs', name: 'docs', title: 'Docs', transport: 'http',
            remote: { url: 'https://docs.test/mcp', headers: {} }, env: {}, createdAt: 1, updatedAt: 1 }],
        bindings: [{ ...reach, id: 'docs-on', serverId: 'docs' }] })) },
    { goesAlong: 'prompts', names: () => [t('capabilities.notice.prompts')],
        save: libraryRow('coding', { v: 1, scope: { kind: 'coding' }, entries: [{ id: 'house-style', ref: { kind: 'doc', artifactId: 'house-style' },
            enabled: true, placement: 'system_append' }] }) },
    { goesAlong: 'nothing more', names: () => [], save: () => {} },
])('names what a Restricted start brings to a shared computer: $goesAlong', async ({ defaults, names, save }) => {
    await addHome();
    save();
    await expect(readNames({ kind: 'inline', definition: { version: 1, defaults: { agentTarget: codex, ...defaults },
        blocks: [{ kind: 'step', id: 'write', document: { text: 'Write it' } }] } })).resolves.toEqual(names());
});

/** An encrypted Run of this person on that computer: a Provider model and the saved key its start sent. */
async function answerOriginalRun(receiptInstallationId = installationId) {
    const secret = new Uint8Array(32).fill(53);
    const credentials = await addHome(secret);
    if (!credentials) throw new Error('Expected an encrypted Account');
    const contentRoot = deriveAccountContentRootV2(secret);
    const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: { ...currentness, accountScopedWriteV2At: null } });
    homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: { status: 'present', revision: 1,
        content: sealProviderConnectionsContentV1({ mode: 'e2ee', catalog: providers, material: { type: 'legacy', secret },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) } });
    const runId = 'ada793c2-d4ee-4ee9-8938-d4619c526ee0';
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
        definition: { version: 1, defaults: { agentTarget: codex, modelSelection: { v: 1, ref: writerModel, updatedAt: 1 } }, inputs: [],
            blocks: [{ kind: 'step', id: 'write', document: { text: 'Write it' } }] },
        admission: { kind: 'user' },
        context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
        effects: { resolveTargetAvailability: async () => true },
    });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    const startChoicesReceipt = sealRunStartChoicesReceiptV1(contentRoot, { serverIdentityId, accountId, installationId: receiptInstallationId, runId },
        [{ selector: { secretReferenceOverlay: { v: 1, bindings: { SHOP_API_KEY: { ref: savedKey, revision: 1 } } } },
            sources: { SHOP_API_KEY: savedKey } }], getRandomBytes);
    const runDataKey = getRandomBytes(32);
    const dataEncryptionKey = encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'workflow-run', contentRoot,
        dataKey: runDataKey, randomBytes: getRandomBytes }));
    homes.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { body: {
        run: createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: accountId, machineId }), checkpointEnvelope: null, resultEnvelope: null,
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'e2ee', runDataKey,
            randomBytes: getRandomBytes, acceptedSnapshot: { ...accepted.snapshot, startChoicesReceipt },
            binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId } })),
        keyCensus: { runId, ownerAccountId: accountId, visibleTeamId: null, encryptionMode: 'e2ee', access: 'owner',
            ownerAccountCurrentness: { mode: 'e2ee', version: 1, contentKeyFingerprint: currentness.contentKeyFingerprint },
            dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, recipients: [] },
    } });
    return { kind: 'inline', replay: { runId }, definition: { version: 1, defaults: {},
        blocks: [{ kind: 'step', id: 'placeholder', document: { text: 'Replay' } }] } };
}

it('names the Provider connection and saved keys the original Run brought when it runs again', async () => {
    const names = await readNames(await answerOriginalRun());
    expect(names).toContain('Writer connection');
    expect(names).toContain('SHOP_API_KEY');
});

it('names nothing for a Run whose saved choices this device can not read', async () => {
    await expect(readNames(await answerOriginalRun('replaced-installation'))).rejects.toThrow();
});
