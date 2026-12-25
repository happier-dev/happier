import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionMetadataTuplePatchV1Schema, V2SessionByIdResponseSchema } from '@happier-dev/protocol';
import { buildSessionCreationCorrespondence, sessionCreationCorrespondenceMatchesV1, type SessionProjectFilesOriginV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { SessionManagedTargetPlacementV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { SessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { decrypt, decodeBase64, encodeBase64, getRandomBytes } from '@/api/encryption';
import { openServedSessionDataEncryptionKey } from '@/api/client/openSessionDataEncryptionKey';
import type { StoredCredentials } from '@/persistence';
import { createAccountEncryptionCurrentnessRequestFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { createPlainProjectAccountRefRow, createProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { readRetainedSessionPlacement } from '@/session/creation/retainedSessionPlacement';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { persistSessionProjectFilesOrigin, retainImplicitManagedProjectFilesOrigin, withSessionProjectFilesOrigin,
  retainManagedGitCheckoutWorkspace, persistSessionManagedGitCheckout, persistSessionPlacementCheckout, persistSessionPlacementEnded } from './sessionProjectFilesOrigin';

// Home HTTP is the boundary. The owner-envelope codec, metadata tuple mutation,
// stored recipe and copied-base codec are real.
vi.mock('axios');
afterEach(() => vi.restoreAllMocks());

const credentials = { token: 'project-files-owner', encryption: null };
const originalPolicy = { v: 1 as const, selection: 'git_worktree' as const, extraIncludePatterns: ['.env.example'], extraIgnorePatterns: ['private/**'] };
const originalPolicyDigest = computeWorkspaceSyncPolicyDigest(originalPolicy);
const correspondence = () => buildSessionCreationCorrespondence({
  identity: { callerCreationNamespace: 'owner', creationKey: 'copied-base' },
  recipe: { execution: { machineId: 'controller', directory: { kind: 'path', path: '/source/project' } },
    organization: { folderId: null, tagIds: [] },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
});
const origin = (sourceRoot = 'C:\\Users\\person\\project'): SessionProjectFilesOriginV1 => ({
  sourceWorkspace: { serverId: 'home', workspaceId: 'source', machineId: 'original', rootPath: sourceRoot },
  targetWorkspace: { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'actual-native-workspace',
    managedId: 'sandbox', controller: { machineId: 'controller', installationId: 'installation' }, rootPath: '/guest/project' },
  ...{ contentPolicyDigest: originalPolicyDigest },
});

function createHome(encrypted?: Readonly<{ credentials: StoredCredentials; dataKey: Uint8Array; dataEncryptionKey: string }>, placement?: SessionManagedTargetPlacementV1) {
  const born = correspondence();
  const ownerCredentials = encrypted?.credentials ?? credentials;
  const mode = encrypted ? 'e2ee' : 'plain';
  const currentness = createAccountEncryptionCurrentnessRequestFixture(ownerCredentials);
  const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }), credentials: ownerCredentials, accountEncryptionMode: mode,
    ...(encrypted ? { storedContentMode: 'e2ee' as const, encryptionKey: encrypted.dataKey, encryptionVariant: 'dataKey' as const } : { storedContentMode: 'plain' as const }),
    metadata: createTestMetadata({ sessionCreationCorrespondenceV1: placement ? { ...born, recipe: { ...born.recipe, managedTargetPlacement: placement } } : born }), agentState: null });
  let raw = createSessionRecordFixture({ id: 'same-session', encryptionMode: mode, metadataLayoutVersion: 1,
    ...(encrypted ? { dataEncryptionKey: encrypted.dataEncryptionKey } : {}),
    metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
    metadataVersion: 1, agentState: null, agentStateVersion: 0, share: null });
  V2SessionByIdResponseSchema.parse({ session: raw });
  vi.mocked(axios.get).mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v2/sessions/same-session') return { status: 200, data: { session: raw } };
    if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
    if (path === '/v1/account/encryption/currentness') return currentness();
    return { status: 404, data: {} };
  });
  vi.mocked(axios.patch).mockImplementation(async (_url, body) => {
    const patch = SessionMetadataTuplePatchV1Schema.parse(body);
    if (patch.mode !== 'owner') throw new Error('Expected existing owner tuple');
    raw = { ...raw, metadata: patch.sharedMetadata.ciphertext, ownerMetadata: patch.ownerMetadata,
      metadataVersion: raw.metadataVersion + 1, agentState: patch.agentState.ciphertext, agentStateVersion: raw.agentStateVersion! + 1 };
    return { status: 200, data: { success: true, metadataLayoutVersion: 1,
      sharedMetadata: { version: raw.metadataVersion }, agentState: { version: raw.agentStateVersion } } };
  });
  return () => raw;
}

describe('native copied Project files retained by the existing Session recipe owner', () => {
  it('persists Project files origin with a KEM-sealed Session data key', async () => {
    const secret = new Uint8Array(32).fill(7);
    const ownerCredentials = { token: 'project-files-owner', encryption: { type: 'legacy' as const, secret } };
    const dataKey = new Uint8Array(32).fill(19);
    const kem = await loadXWingDraft11();
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(secret)));
    const dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      suite: 'other', purpose: 'session', dataKey, kem, recipientPublicKey: recipient.publicKey, randomBytes: getRandomBytes,
    }));
    recipient.secretKey.fill(0);
    const readRaw = createHome({ credentials: ownerCredentials, dataKey, dataEncryptionKey });
    expect(await openServedSessionDataEncryptionKey({ credential: ownerCredentials, session: readRaw() })).toEqual({
      key: dataKey, custody: 'current',
    });

    const retained = await persistSessionProjectFilesOrigin({ credentials: ownerCredentials, sessionId: 'same-session', origin: origin() });
    expect(retained.origin).toEqual(origin());
    expect(retained.snapshot.ownerMetadata).toMatchObject({ system: { sessionCreationCorrespondenceV1: {
      recipe: { projectFilesOrigin: origin() },
    } } });
    expect(readRaw().ownerMetadata).toMatchObject({ t: 'encrypted' });
    expect(SessionSharedMetadataV1Schema.parse(decrypt(dataKey, 'dataKey', decodeBase64(readRaw().metadata))))
      .toEqual(retained.snapshot.metadata);
    const recovered = await persistSessionProjectFilesOrigin({ credentials: ownerCredentials, sessionId: 'same-session', origin: origin('/other/project') });
    expect(recovered.origin).toEqual(origin());
  });

  it.each(['new', 'legacy'] as const)('retains the exact native Git checkout and repository for a %s ref', async (refKind) => {
    const serverId = 'srv_native_git';
    await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: 'https://native-git.invalid' });
    const raw = createHome();
    const creation = { homeId: serverId, managedId: 'native-resource',
      controller: { machineId: 'controller', installationId: 'installation' } };
    const checkoutPath = '/guest/workspaces/session-1';
    const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'owner/project' };
    const legacy = { v: 2 as const, kind: 'managed' as const, serverId, id: 'legacy-checkout',
      managedId: creation.managedId, controller: creation.controller, rootPath: checkoutPath, createdAtMs: 1 };
    const rows: unknown[] = refKind === 'legacy' ? [createPlainProjectAccountRefRow(legacy)] : [];
    let writes = 0;
    vi.mocked(axios.post).mockImplementation(createProjectAccountRowsHttpBoundary(rows, {
      beforeMutation: request => { writes += request.mutations.length; },
    }));
    try {
      const admission = { credentials, creation, checkoutPath, repository };
      const targetWorkspace = await retainManagedGitCheckoutWorkspace(admission);
      const checkout = { repository, targetWorkspace, checkoutPath };
      const workspaceRows = rows.filter(row => (row as { key?: { kind?: string } }).key?.kind === 'workspace-ref');
      expect(workspaceRows).toEqual([
        expect.objectContaining({ key: { kind: 'workspace-ref', serverId, id: targetWorkspace.workspaceId },
          content: expect.objectContaining({ v: expect.objectContaining({
            value: expect.objectContaining({ repositoryIdentity: repository }),
          }) }) }),
      ]);
      if (refKind === 'legacy') expect(targetWorkspace.workspaceId).toBe(legacy.id);
      // A new ref also initializes the Account relationship graph.
      const firstAcceptanceWrites = refKind === 'new' ? 2 : 1;
      expect(writes).toBe(firstAcceptanceWrites);
      expect(await retainManagedGitCheckoutWorkspace(admission)).toEqual(targetWorkspace);
      expect(writes).toBe(firstAcceptanceWrites);
      const retained = await persistSessionManagedGitCheckout({ credentials, sessionId: 'same-session', checkout });
      expect(retained.checkout).toEqual(checkout);
      expect(retained.snapshot.ownerMetadata).toMatchObject({ system: { sessionCreationCorrespondenceV1: {
        recipe: { managedGitCheckout: checkout } } } });
      expect(raw().ownerMetadata).toBeDefined();
    } finally { withdrawActiveProjectAccountRowsSnapshot(); }
  });
  it('lets a Session placed by its own start reopen in the checkout it cloned instead of cloning again', async () => {
    createHome(undefined, { managedId: 'sandbox', workspaceRoot: '/workspace', projectFiles: { kind: 'git_clone', branch: 'main', source: {
      provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
      repository: { nameWithOwner: 'owner/project', cloneUrl: 'https://github.com/owner/project.git' }, protocol: 'https' } } });
    const retained = await persistSessionPlacementCheckout({ credentials, sessionId: 'same-session', checkoutPath: '/guest/workspaces/session-1' });
    expect(readRetainedSessionPlacement(retained.correspondence.recipe, '/source/project')).toEqual({
      managedId: 'sandbox', workspaceRoot: '/guest/workspaces/session-1', projectFiles: { kind: 'none' } });
    await persistSessionPlacementEnded({ credentials, sessionId: 'same-session' });
    const { correspondence: handedOff } = await persistSessionPlacementCheckout({ credentials, sessionId: 'same-session', checkoutPath: '/guest/workspaces/session-1' });
    expect(readRetainedSessionPlacement(handedOff.recipe, '/source/project')).toBeUndefined();
    // Creating it again under the same key still finds this Session, but never one that names another target.
    const named = (managedId: string) => ({ ...correspondence(), recipe: { ...correspondence().recipe, managedTargetPlacement: { managedId, workspaceRoot: '/workspace' } } });
    expect(sessionCreationCorrespondenceMatchesV1(handedOff, named('sandbox'))).toBe(true);
    expect(sessionCreationCorrespondenceMatchesV1(handedOff, named('other-sandbox'))).toBe(false);
  });
  it('retains the actual endpoints of an implicit managed Copy once in the owner recipe', async () => {
    const serverId = 'srv_implicit_copy';
    await seedTestServerProfile({ id: serverId, homeId: serverId, serverUrl: 'https://implicit-copy.invalid' });
    createHome();
    const rows: unknown[] = [];
    vi.mocked(axios.post).mockImplementation(createProjectAccountRowsHttpBoundary(rows));
    const managedCreation = { homeId: serverId, managedId: 'sandbox',
      controller: { machineId: 'controller', installationId: 'installation' } };
    const recipe = { ...correspondence().recipe, managedCreation, projectFiles: { kind: 'copy_once' as const } };
    const workspace = { hostRoot: '/actual/git-root', targetRoot: '/guest/materialized-root' };
    try {
      const origin = await retainImplicitManagedProjectFilesOrigin({ credentials, recipe, workspace });
      const retry = await retainImplicitManagedProjectFilesOrigin({ credentials, recipe, workspace });
      if (!origin) throw new Error('The attached birth recipe owns the placed copy');
      const retained = await persistSessionProjectFilesOrigin({ credentials, sessionId: 'same-session', origin });
      expect(retained.origin).toEqual(retry);
      expect(retained.origin).toMatchObject({
        sourceWorkspace: { serverId, machineId: 'controller', rootPath: workspace.hostRoot },
        targetWorkspace: { v: 2, kind: 'managed', serverId, managedId: 'sandbox', controller: managedCreation.controller, rootPath: workspace.targetRoot },
      });
      expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: { kind: 'workspace-ref', serverId, id: retained.origin.sourceWorkspace.workspaceId } }),
        expect.objectContaining({ key: { kind: 'workspace-ref', serverId, id: retained.origin.targetWorkspace.workspaceId } }),
      ]));
      expect(retained.origin.baseline).toBeUndefined();
      // A folder of another computer keeps that computer as the place its changes go back to.
      const sourceWorkspace = { serverId, workspaceId: 'selected-source', machineId: 'original', rootPath: '/original/project' };
      expect(await retainImplicitManagedProjectFilesOrigin({ credentials, recipe, workspace, sourceWorkspace }))
        .toMatchObject({ sourceWorkspace, targetWorkspace: { managedId: 'sandbox', rootPath: workspace.targetRoot } });
    } finally { withdrawActiveProjectAccountRowsSnapshot(); }
  });

  it('includes the actual native address and original source in the existing birth correspondence', () => {
    const contentPolicyDigest = originalPolicyDigest;
    const retained = withSessionProjectFilesOrigin(correspondence(), { ...origin(), ...{ contentPolicyDigest }, baseline: { entries: [] } });
    expect(retained.recipe.projectFilesOrigin?.targetWorkspace).toEqual(origin().targetWorkspace);
    expect(retained.recipe.projectFilesOrigin?.sourceWorkspace).toEqual(origin().sourceWorkspace);
    expect(retained.recipe.projectFilesOrigin?.baseline).toBeUndefined();
    expect(retained.recipe.projectFilesOrigin).toMatchObject({ contentPolicyDigest });
  });

  it('recovers the original endpoints after the same Session restarts, without reinterpreting the source on its controller', async () => {
    const readRaw = createHome();
    const initial = await persistSessionProjectFilesOrigin({ credentials, sessionId: 'same-session', origin: origin() });
    expect(initial.origin).toEqual(origin());
    // The child parses the shared envelope before combining it with owner metadata.
    expect(SessionSharedMetadataV1Schema.parse(initial.snapshot.metadata)).toEqual(JSON.parse(readRaw().metadata));
    expect(initial.snapshot).toMatchObject({
      ownerMetadata: { system: { sessionCreationCorrespondenceV1: { recipe: { projectFilesOrigin: origin() } } } },
      ownerMetadataEnvelope: readRaw().ownerMetadata,
    });
    // A new call has no daemon registry or in-memory recipe from the first call.
    const recovered = await persistSessionProjectFilesOrigin({ credentials, sessionId: 'same-session', origin: origin('C:\\other-host\\project') });
    expect(recovered.origin).toEqual(initial.origin);
    expect(recovered.origin.sourceWorkspace.rootPath).toBe('C:\\Users\\person\\project');
    expect(recovered.origin.baseline).toBeUndefined();
    const envelope = readRaw().ownerMetadata;
    expect(JSON.stringify(envelope)).toContain('actual-native-workspace');
    expect(JSON.stringify(envelope)).not.toContain('"machineId":"sandbox"');
  });

  it('surfaces a metadata write refusal before launch instead of pretending the base was retained', async () => {
    createHome();
    vi.mocked(axios.patch).mockResolvedValue({ status: 403, data: { error: 'forbidden' } });
    await expect(persistSessionProjectFilesOrigin({ credentials, sessionId: 'same-session', origin: origin() }))
      .rejects.toMatchObject({ response: { status: 403 } });
  });
});
