import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { SessionCreationCorrespondenceV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { readSessionAttachFromFile, type SessionAttachSecret } from '../../../../../../cli/src/agent/runtime/sessionAttach';
import { ApiClient } from '../../../../../../cli/src/api/api';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { handleResumeCommand } from '../../../../../../cli/src/cli/commands/resume';
import { readOrCreateInstallationIdentity } from '../../../../../../cli/src/daemon/identity/store';
import { getMemoryWindow } from '../../../../../../cli/src/daemon/memory/getMemoryWindow';
import { withConfiguredDaemonTestHome } from '../../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit';
import type { StoredCredentials } from '../../../../../../cli/src/persistence';
import { resolveForkCutoffSeqInclusive } from '../../../../../../cli/src/session/fork/resolveForkCutoffSeqInclusive';
import { openSessionForRead } from '../../../../../../cli/src/session/transport/encryption/sessionEncryptionContext';
import { sealSessionMessageContent } from '../../../../../../cli/src/session/transport/encryption/sessionEncryptionContext';
import { commitSessionStoredMessage, fetchSessionById } from '../../../../../../cli/src/session/transport/http/sessionsHttp';
import { createAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { registerAccountEncryptionRoutes } from '../account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '../account/registerAccountProfileRoute';
import { featuresRoutes } from '../features/featuresRoutes';
import { sessionRoutes } from './sessionRoutes';

type ManagedBirth = Readonly<{ machineId: string; origin: string; sessionId: string; sessionKey: Uint8Array; credentials: StoredCredentials; directory: string }>;

describe('CLI readers of a managed Session birth (SQLite + HTTP)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-managed-birth-readers-', initAuth: true, env: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    /** The enrolled guest's real CLI commits the birth, so its envelope is whatever that route stores. */
    async function withManagedBirth(run: (birth: ManagedBirth) => Promise<void>): Promise<void> {
        await withConfiguredDaemonTestHome({ prefix: 'managed-birth-readers-' }, async ({ homeDir }) => {
            const owner = await createRotatedE2eeAccount();
            const custodian = await createRotatedE2eeAccount();
            const homeId = await getOrCreateServerIdentityId();
            const installation = await readOrCreateInstallationIdentity();
            const guest = await db.machine.create({ data: { id: randomUUID(), accountId: owner.accountId, metadata: '{}',
                installationId: installation.installationId,
                installationMlDsa65PublicKey: Uint8Array.from(deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installation.privateKey, 'base64url'))) } });
            const controller = { machineId: randomUUID(), installationId: randomUUID() };
            await db.machine.create({ data: { id: controller.machineId, accountId: custodian.accountId, metadata: '{}',
                installationId: controller.installationId } });
            const managed = await db.managedMachine.create({ data: {
                homeId, custodianAccountId: custodian.accountId, enrolledMachineId: guest.id,
                controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
                admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: owner.accountId },
                launch: {}, retention: {}, wakeOnAcceptedMessage: false, allocation: 'bound',
            } });
            const credentials: StoredCredentials = {
                token: await auth.createToken(owner.accountId, undefined, {
                    signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' }),
                encryption: { type: 'rotatedContent', contentRoot: owner.rotatedRoot, recoveryLocator: new Uint8Array(32) },
            };
            const tag = deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: `manual:${randomUUID()}` });
            const app = createAuthenticatedTestApp({ authentication: 'real' });
            featuresRoutes(app);
            registerAccountEncryptionRoutes(app);
            registerAccountProfileRoute(app);
            sessionRoutes(app);
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            try {
                const api = await runWithServerHttpBaseUrl(origin, () => ApiClient.create(credentials));
                const born = await runWithServerHttpBaseUrl(origin, () => api.getOrCreateSession({
                    tag, state: null, localBirthMachineId: guest.id,
                    metadata: {
                        path: homeDir, host: 'guest', homeDir, happyHomeDir: homeDir, happyLibDir: homeDir, happyToolsDir: homeDir,
                        machineId: guest.id, flavor: 'claude', claudeSessionId: 'native-managed-session',
                        sessionCreationCorrespondenceV1: SessionCreationCorrespondenceV1Schema.parse({
                            v: 1, sessionCreationTag: tag,
                            recipe: {
                                execution: { machineId: guest.id, directory: { kind: 'path', path: homeDir } },
                                managedCreation: { homeId, managedId: managed.id, controller },
                                organization: { folderId: null, tagIds: [] },
                                agentTarget: { kind: 'agent', identity: { pluginId: 'example.external-agent', localId: 'external' } },
                                modelSelection: null, profileId: null, requestedPermissionMode: null, agentModeId: null, configuration: null,
                                connectedServices: null, capabilitySelection: null, transcriptStorage: null, terminal: null,
                                agentSessionStartupInstructionsMarkerV1: null, checkout: null,
                            },
                        }),
                    },
                }));
                if (born?.encryptionMode !== 'e2ee') throw new Error('Expected the committed encrypted managed Session');
                const stored = await db.sessionDataKeyEnvelope.findUniqueOrThrow({ where: {
                    sessionId_recipientAccountId: { sessionId: born.id, recipientAccountId: owner.accountId } } });
                expect(readEncryptedDataKeyEnvelopeV1Tag(stored.encryptedDataKey)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
                await run({ origin, machineId: guest.id, sessionId: born.id, sessionKey: born.encryptionKey, credentials, directory: homeDir });
            } finally {
                await app.close();
            }
        });
    }

    it('resumes the ended Session with its committed key', async () => {
        await withManagedBirth(async ({ origin, machineId, sessionId, sessionKey, credentials, directory }) => {
            await db.session.update({ where: { id: sessionId }, data: { active: false } });
            let attached: SessionAttachSecret | null = null;
            let openedDirectory: string | null = null;
            await runWithServerHttpBaseUrl(origin, () => handleResumeCommand([sessionId], {
                readCredentialsFn: async () => credentials,
                readAccountSettingsFn: async () => accountSettingsParse({}),
                resolveContributionRegistryFn: async () => null,
                // The command runs on the Session's own computer; anywhere else that computer would reopen it.
                attachDeps: { readActiveMachineIdFn: async () => machineId },
                chdirFn: next => { openedDirectory = next; },
                // The vendor process starts here; everything before it is the real resume path.
                resolveAgentHandlerFn: async () => async context => {
                    const path = context.directSessionLaunch?.sessionAttachFilePath;
                    if (!path) throw new Error('Expected the resume attach file');
                    attached = await readSessionAttachFromFile(path);
                },
            }));
            expect(openedDirectory).toBe(directory);
            expect(attached).toMatchObject({ encryptionMode: 'e2ee', encryptionVariant: 'dataKey', encryptionKey: sessionKey });
        });
    });

    it('reads its transcript for memory and Fork', async () => {
        await withManagedBirth(async ({ origin, sessionId, sessionKey, credentials }) => {
            const text = 'quartz managed prompt';
            await runWithServerHttpBaseUrl(origin, async () => {
                const committed = await commitSessionStoredMessage({ token: credentials.token, sessionId, localId: randomUUID(), messageRole: 'user',
                    content: sealSessionMessageContent({ mode: 'e2ee', ctx: { encryptionKey: sessionKey, encryptionVariant: 'dataKey' },
                        payload: { role: 'user', content: { type: 'text', text } } }) });
                const window = await getMemoryWindow({ credentials, sessionId, seqFrom: committed.seq, seqTo: committed.seq, paddingMessages: 0 });
                expect(window.snippets.map(snippet => snippet.text)).toEqual([`User: ${text}`]);
                const parentRawSession = await fetchSessionById({ reason: 'session-control', token: credentials.token, sessionId });
                if (!parentRawSession) throw new Error('Expected the managed parent Session');
                const { crypto: parentCrypto } = await openSessionForRead({
                    credentials, rawSession: parentRawSession, accountEncryptionMode: 'e2ee',
                });
                expect(await resolveForkCutoffSeqInclusive({ credentials, parentSessionId: sessionId, parentCrypto,
                    targetSeqInclusive: committed.seq })).toMatchObject({ cutoffSeqInclusive: 0, firstPrompt: { text } });
            });
        });
    });
});
