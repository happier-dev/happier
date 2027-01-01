import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ArtifactActionOutputSchemasV1, type ArtifactActionInputV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';

import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { HappyError } from '@/utils/errors/errors';
import { readArtifactActionFailure, type ArtifactActionsClient } from '@/components/artifacts/artifactActionsClient';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createUiArtifactAction } from '@/sync/ops/actions/artifactActionDeps';
import { admittedAccountActionRequester, type AdmittedAccountActionRequester } from '@/sync/domains/scope/serverAccountScope';
import { Encryption } from '@/sync/encryption/encryption';
import {
    createArtifactWithHeaderResultViaApi,
    fetchArtifactHtmlPreviewFromApi,
    fetchArtifactWithBodyFromApi,
} from '@/sync/engine/artifacts/syncArtifacts';

/** The transport boundary stores writes while create and a new reader use the production Artifact owner. */
export async function createVisualSnapshotArtifactBoundary(mode: 'plain' | 'e2ee') {
    const accountId = 'owner';
    const homeId = `srv_${'c'.repeat(32)}`;
    const secret = new Uint8Array(32).fill(23);
    const encryption = mode === 'e2ee' ? await Encryption.create(secret) : null;
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const currentness = mode === 'e2ee' ? await createSealingLegacyAccountEncryptionCurrentnessFixture({
        secret, homeId, accountId,
    }) : null;
    const store = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: mode });
    const request = async (path: string, init?: RequestInit): Promise<Response> => {
        if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
        if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 && currentness) return Response.json(currentness);
        return await (store.handle(path, init) ?? Response.json({ error: 'unknown route' }, { status: 404 }));
    };
    const api = { accountId, homeId, credentials, encryption, request, isCurrent: () => true };
    const ids: string[] = [];
    const scope = { accountId, serverId: homeId };
    const account = {
        accountId, serverId: homeId, credentials, request,
        assertCurrent: () => {},
        createArtifactDocument: async ({ artifactId, body, header, owner, savedBy, checks, filing, returned, signal }: Parameters<LazyActionAccountContext['createArtifactDocument']>[0]) => {
            if (!artifactId) throw new Error('Expected the prepared Artifact id');
            ids.push(artifactId);
            const { artifact } = await createArtifactWithHeaderResultViaApi({ ...api, artifactId, accountMode: mode,
                header, body, owner, savedBy, checks, filing, returned, signal, artifactDataKeys: new Map(), addArtifact: () => {} });
            if (!artifact.isDecrypted || artifact.bodyVersion === undefined) throw new Error('Expected an acknowledged Artifact');
            return { artifactId: artifact.id, revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion }, artifact };
        },
    } satisfies Pick<LazyActionAccountContext, 'accountId' | 'serverId' | 'credentials' | 'request' | 'assertCurrent' | 'createArtifactDocument'>;
    // The test fixture supplies only the captured Account transport and the create port. Other Actions are outside this journey.
    const action = createUiArtifactAction(account as unknown as LazyActionAccountContext);
    const create: ArtifactActionsClient['createArtifact'] = async (
        input: ArtifactActionInputV1<'artifact.create'>, operation,
    ) => {
        const context: ActionExecutorContext & AdmittedAccountActionRequester = {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: homeId, defaultSessionId: operation?.defaultSessionId, [admittedAccountActionRequester]: scope,
        };
        const result = await action({ actionId: 'artifact.create', input, context, signal: operation?.signal });
        const acknowledgement = ArtifactActionOutputSchemasV1['artifact.create'].safeParse(result);
        return acknowledgement.success ? { ok: true, value: acknowledgement.data }
            : { ok: false, failure: { code: readArtifactActionFailure(result).code } };
    };
    const reopen = async (artifactId: string) => {
        const freshRead = { ...api, artifactId, artifactDataKeys: new Map() };
        const artifact = await fetchArtifactWithBodyFromApi(freshRead);
        const { bundle } = await fetchArtifactHtmlPreviewFromApi({ ...freshRead, artifact: artifact ?? undefined });
        return { artifact, bundle };
    };
    const loseNextCreateAnswer = () => store.afterNextCreate(async () => {
        throw new HappyError('Lost response', false, { code: 'outcome_unknown' });
    });
    return { create, store, reopen, ids, loseNextCreateAnswer };
}
