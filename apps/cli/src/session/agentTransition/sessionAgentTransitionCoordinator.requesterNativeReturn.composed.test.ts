import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';

import { accountSettingsParse, ProviderConnectionIdSchema } from '@happier-dev/protocol';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import type { ApiClient } from '@/api/api';
import axios from '@/api/client/credentialAxios';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildExistingSessionAttachContext } from '@/daemon/sessionEncryption/resolveExistingSessionAttachContext';
import { resolveRequesterSessionRuntimeDirectories } from '@/daemon/sessionEncryption/requesterSessionRuntimeDirectories';
import { commitDaemonLaunchSession } from '@/daemon/spawn/commitDaemonLaunchSession';
import { prepareDaemonConnectedServices } from '@/daemon/spawn/prepareDaemonConnectedServices';
import { resolveSpawnBackendIdentity } from '@/daemon/spawn/resolveSpawnBackendIdentity';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createCustomAcpAdmittedRuntimeFixture } from '@/plugins/testkit/customAcp';
import { createLocalSessionHandoffMetadataStore } from '@/session/handoff/metadata/localSessionHandoffMetadataStore';
import { tryReadApiSessionMetadataForLayout } from '@/session/metadata/sessionMetadataLayout';
import { requestInactiveSessionResume } from '@/session/services/requestInactiveSessionResume';
import type { SpawnSessionOptions, SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { runSessionAgentTransition } from './sessionAgentTransitionCoordinator';
import { buildTransitionRequest, createTransitionDepsHarness, overrideOrdinaryTransitionTransport } from './sessionAgentTransitionTestkit';

it('returns each requester to the Claude conversation created before switching to their custom Agent', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('Unexpected network request'); });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const root = await mkdtemp(join(tmpdir(), 'happier-requester-native-return-'));
    onTestFinished(() => rm(root, { force: true, recursive: true }));
    const runtime = await createCustomAcpAdmittedRuntimeFixture({ controller: pluginReloadController,
        runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
    onTestFinished(() => runtime.dispose());
    const activeServerDir = join(root, 'server');
    const materializedRoot = join(root, 'materialized');
    const recordStore = createLocalSessionHandoffMetadataStore({ activeServerDir });
    const ownerHome = join(root, 'owner');
    await mkdir(ownerHome);
    const transcript = 'conversation.jsonl';
    await writeFile(join(ownerHome, transcript), 'owner-history');
    const claude = runtime.registry.contributes.agentDefinitionsById.get('claude')!;
    const custom = [...runtime.registry.contributes.agentDefinitionsById.values()]
        .find(agent => agent.identity?.pluginId === 'happier.agent.custom-acp')!;
    const api = new Proxy({} as ApiClient, { get() { throw new Error('Unexpected Connected Account read'); } });

    const acpRows = new Map<string, ReturnType<typeof AcpCatalogRecordV1Schema.parse>>();
    const http = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const path = new URL(String(url)).pathname;
        const catalog = acpRows.get(String(config?.headers?.Authorization));
        if (catalog && path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
            return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        }
        if (catalog && path === ACP_CATALOG_ROWS_ROUTE_V1) {
            return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: catalog } } };
        }
        throw new Error(`Unexpected Account read: ${path}`);
    });
    onTestFinished(() => { http.mockRestore(); });

    async function roundTrip(accountId: string) {
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`, encryption: null };
        const customId = `bot-${accountId}`;
        const catalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
            id: customId, name: customId, title: customId, launch: { kind: 'command', command: customId, args: [] }, env: {},
            capabilities: { supportsLoadSession: true, supportsModes: 'unknown', supportsModels: 'unknown',
                supportsConfigOptions: 'unknown', promptImageSupport: 'no' }, createdAt: 1, updatedAt: 2,
        }] });
        acpRows.set(`Bearer ${credentials.token}`, catalog);
        const operationContext = createInvocationSavedSecretOperationContextV1({
            credentials, serverHttpBaseUrl: resolveServerHttpBaseUrl(), isCurrent: async () => true,
            machineAdmission: { actorAccountId: accountId, custodianAccountId: 'owner' },
            snapshot: { source: 'cache', settings: accountSettingsParse({}), settingsVersion: 1,
                loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
                providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } },
        });
        const sessionId = `session-${accountId}`;
        const providerConnectionId = ProviderConnectionIdSchema.parse(`provider-${accountId}`);
        const modelId = 'provider-model';
        const requester = resolveRequesterSessionRuntimeDirectories({ activeServerDir,
            connectedServicesMaterializationBaseDir: materializedRoot, attribution: { accountId } });
        let row = createSessionRecordFixture({ id: sessionId, active: false, pendingVersion: undefined, encryptionMode: 'plain',
            metadataLayoutVersion: 0, ownerMetadata: null, dataEncryptionKey: null, share: null });
        const launches: Array<{ agent: string; key: string; home: string; resume: string | null; history: string | null }> = [];
        const launch = async (options: SpawnSessionOptions): Promise<SpawnSessionResult> => {
            const context = await buildExistingSessionAttachContext({ rawSession: row, credentials, accountEncryptionMode: 'plain' });
            if (!context.ok) throw new Error(JSON.stringify(context));
            const identity = await resolveSpawnBackendIdentity({
                existingSessionId: sessionId, resume: options.resume ?? '', agentTarget: options.agentTarget,
                backendTarget: options.backendTarget, credentials, admittedPendingSessionAttach: { sessionId, context },
            });
            if (!identity.ok) throw new Error(JSON.stringify(identity.error));
            const agent = identity.effectiveAgentTarget?.definitionId ? custom : claude;
            const resume = identity.effectiveResume;
            const prepared = await prepareDaemonConnectedServices({
                options, normalizedExistingSessionId: sessionId, requestedSessionId: '', effectiveResume: resume,
                allowNativeAccountCredentials: false, accountSettingsSnapshot: null, catalogAgentId: identity.catalogAgentId,
                credentials, api, ...requester, connectedServiceRefreshCoordinator: null, pluginRuntimeRegistry: runtime.registry,
                processEnv: { HOME: ownerHome, USERPROFILE: ownerHome },
            });
            if (!prepared.ok) throw new Error(JSON.stringify(prepared.result));
            const home = agent === claude ? prepared.auth?.env.CLAUDE_CONFIG_DIR : prepared.auth?.env.HOME;
            if (!home) throw new Error('Requester native home is missing');
            const history = resume ? await readFile(join(home, transcript), 'utf8').catch((error: NodeJS.ErrnoException) => {
                if (error.code !== 'ENOENT') throw error;
                return null;
            }) : null;
            launches.push({ agent: agent.id, key: prepared.materializationKey, home, resume: resume || null, history });
            if (resume && !history) return { type: 'error',
                errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, runtimeFailureReason: 'AGENT_RESUME_PROVIDER_STATE_MISSING',
                errorMessage: 'Missing conversation' };
            if (agent === claude && !resume) {
                // The vendor starts the conversation in the home it received and publishes its native resume ID.
                await writeFile(join(home, transcript), `history-${accountId}`);
                row = { ...row, metadata: JSON.stringify({ ...JSON.parse(row.metadata!), claudeSessionId: 'conversation' }) };
            }
            row = { ...row, active: true };
            return { type: 'success', sessionId };
        };
        const born = await commitDaemonLaunchSession({ credentials, directory: root, startingMachineId: null, accountSettings: {},
            options: { directory: root, machineId: 'machine-1', backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
                modelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId, modelId } } },
            api: { getOrCreateSession: async request => {
                const metadata = tryReadApiSessionMetadataForLayout(request.metadata, row.metadataLayoutVersion);
                const { agentStateVersion } = row;
                if (!metadata || agentStateVersion === undefined) throw new Error('Invalid Session launch projection');
                row = { ...row, metadata: JSON.stringify(request.metadata) };
                return {
                    id: sessionId,
                    seq: row.seq,
                    encryptionMode: 'plain',
                    metadata,
                    metadataVersion: row.metadataVersion,
                    agentState: null,
                    agentStateVersion,
                    sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } },
                    launchWitness: { accountEncryptionMode: 'plain', rawSession: { ...row } },
                };
            } },
        });
        if (!born.ok) throw new Error(JSON.stringify(born.result));
        expect(await launch(born.session.options)).toMatchObject({ type: 'success' });

        const harness = createTransitionDepsHarness({
            readAgentCatalogSnapshot: () => runtime.registry.contributes,
            decryptOwnerMetadataView: tryDecryptSessionOwnerMetadataView,
            localAgentNativeResumeRecordStore: recordStore,
            requestSessionStop: async () => {
                row = { ...row, active: false };
                return { ok: true, sessionId, stopped: true };
            },
            applySessionAgentTransitionCutover: async ({ currentView }) => {
                if (currentView.kind !== 'legacy_v0') throw new Error('Expected the plain Session cutover');
                row = { ...row, metadata: currentView.metadataCiphertext, metadataVersion: row.metadataVersion + 1 };
                return { ok: true, dividerSeq: row.seq };
            },
            requestInactiveSessionResume: input => requestInactiveSessionResume({ ...input, spawnSession: launch }),
        });
        overrideOrdinaryTransitionTransport(harness, async (resolve, input) => {
            const result = await resolve(input);
            return result.ok ? { ...result, sessionId, rawSession: { ...row } } : result;
        });
        const transition = (expectedCurrentAgentId: string, selection: ReturnType<typeof buildTransitionRequest>['selection'], localId: string) =>
            runSessionAgentTransition({ credentials, operationContext, deps: harness.deps, request: buildTransitionRequest({
                sessionId, expectedCurrentAgentId, selection, input: { text: 'continue', localId, meta: {} },
            }) });
        expect(await transition('claude', { v: 1, agentId: `acp:${customId}` }, 'away')).toMatchObject({ type: 'accepted' });
        expect(launches[1]).toMatchObject({ agent: custom.id, key: sessionId, resume: null });
        // The successful turn while Claude is away must precede the return.
        row = { ...row, seq: row.seq + 1 };
        const returned = await transition(`acp:${customId}`, { v: 1, agentId: 'claude', providerConnectionId, modelId }, 'back');
        return { accountId, sessionId, launches, returned };
    }

    const guests = [await roundTrip('guest-one'), await roundTrip('guest-two')];
    const diagnostic = JSON.stringify(guests, null, 2);
    for (const { accountId, launches, returned } of guests) {
        const [first, away, back] = launches;
        expect(first!.home, diagnostic).toBe(join(materializedRoot, 'requester-accounts', `account-${accountId}`,
            createHash('sha256').update(first!.key).digest('hex'), 'claude'));
        expect(away!.home, diagnostic).toContain(join('requester-accounts', `account-${accountId}`));
        expect(back, diagnostic).toMatchObject({ key: first!.key, home: first!.home, resume: 'conversation', history: `history-${accountId}` });
        expect(returned).toMatchObject({ type: 'accepted' });
    }
    expect(guests[0]!.launches[2]!.home).not.toBe(guests[1]!.launches[2]!.home);
    expect(await readFile(join(ownerHome, transcript), 'utf8')).toBe('owner-history');
}, 30_000);
