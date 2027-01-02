import { randomUUID } from 'node:crypto';
import { decodeBase64 } from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { STORE_ADOPT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ARTIFACT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { LAUNCH_PROFILE_ARTIFACT_KIND_V1, PROMPT_DOC_ARTIFACT_KIND_V2, tryDeriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { buildLaunchProfileArtifactHeaderV1, LaunchProfileArtifactV1Schema } from '@happier-dev/protocol/launchProfiles/launchProfileArtifactV1';
import { PROFILE_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/profiles/profileActionIdsV1';
import { PROFILE_RECORDS_ROUTE_V1, PROFILE_ROWS_ROUTE_V1, type ProfileRowMutationV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { SESSION_PRESET_BODY_VERSION, StoredLaunchProfileV2Schema } from '@happier-dev/protocol/profiles/v2/schema';
import { HAPPIER_COMMUNITY_SOURCE_ID } from '@happier-dev/protocol/registries';

import { auth } from '@/app/auth/auth';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAccountArtifactStore } from '../../../../../../cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { createCliProfileActionExecuteV1 } from '../../../../../../cli/src/session/actions/cliActionDeps/createCliProfileActionDeps';
import { createCliArtifactActions } from '../../../../../../cli/src/session/actions/artifactActions';
import { createUnavailableActionTransportDeps } from '../../../../../../cli/src/testkit/actionTransportDeps';
import { registerAccountSettingsRoutes } from '../account/registerAccountSettingsRoutes';
import { registerProfileRowsRoutes } from '../account/registerProfileRowsRoutes';
import { registerProfileTransferRoutes } from '../account/registerProfileTransferRoutes';
import { createReviewedChildAuthorizationFixture } from './reviewedChildAuthorization.composed.testkit';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-signed-preset-add-', initAuth: true, initEncrypt: true, initFiles: true,
        env: {
            AUTH_REQUIRED_LOGIN_PROVIDERS: '',
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: 'true',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
        },
    });
}, 300_000);
afterAll(async () => { await harness?.close(); });

const storeInput = { kind: 'launchProfile', source: { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId: 'published-preset', version: '1' } };
const revision = { headerVersion: 1, bodyVersion: 1 };
const row = (id: string, profile?: ReturnType<typeof StoredLaunchProfileV2Schema.parse>): ProfileRowMutationV1 => ({
    id, operation: 'create', expectedRevision: 'absent',
    content: { t: 'plain', v: { v: 1, id, enabled: true, promptStack: [], skillSeeds: [], secretBindings: {},
        definition: profile ? { kind: 'inline', profile } : { kind: 'artifact', artifactId: id } } },
    artifactRevision: profile ? null : { artifactId: id, ...revision },
    referencedSavedSecretIds: [], savedSecretRevisions: [],
});

function preset(id: string) {
    return LaunchProfileArtifactV1Schema.parse({ kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1,
        profile: { v: SESSION_PRESET_BODY_VERSION, id, name: 'Release checklist', createdAt: 1, updatedAt: 1 } });
}

async function setup(accountScopedToken?: true) {
    const installed = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const installedToken = await auth.createToken(installed.id, undefined,
        { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
    const observed: { path: string; status: number; credentials: 'installed' | 'requester' | 'signed' }[] = [];
    const f = await createReviewedChildAuthorizationFixture({
        artifactReads: true, allowedActionIds: [STORE_ADOPT_ACTION_ID_V1], accountScopedToken,
        configureApp: app => {
            registerAccountSettingsRoutes(app);
            registerProfileRowsRoutes(app);
            registerProfileTransferRoutes(app);
            app.addHook('onSend', async (request, reply, payload) => {
                if (request.url === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 || request.url.startsWith(PROFILE_ROWS_ROUTE_V1)
                    || request.url === '/v2/account/settings') {
                    const authorization = request.headers.authorization;
                    observed.push({ path: request.url, status: reply.statusCode, credentials: authorization === undefined
                        ? 'signed' : authorization === `Bearer ${installedToken}` ? 'installed' : 'requester' });
                }
                return payload;
            });
        },
    }, installed.id);
    const root = await f.root(STORE_ADOPT_ACTION_ID_V1, storeInput);
    async function createPreset(options?: { asInstalled?: true }) {
        const artifactId = randomUUID();
        const body = preset(artifactId);
        const store = createAccountArtifactStore({
            ...(options?.asInstalled ? { credentials: { token: installedToken, encryption: null } }
                : { accountContent: { accountId: f.account.id, encryption: null, accountE2eeCustody: undefined,
                    accountXWingPublicKey: undefined } }),
            getAccountEncryptionMode: async () => 'plain',
        });
        return runWithServerHttpBaseUrl(f.origin, () => store.create({
            artifactId, header: buildLaunchProfileArtifactHeaderV1(body), body: JSON.stringify(body),
            ...(options?.asInstalled ? {} : { authorizationHeaders: request => f.headers(root, { ...request, effectActionId: ARTIFACT_CREATE_ACTION_ID_V1 }) }),
        }));
    }
    const signed = async (method: 'GET' | 'POST', path: string, body?: ProfileRowMutationV1, authorization = root) =>
        f.app.inject({ method, url: path, headers: await f.headers(authorization, { effectActionId: PROFILE_CREATE_ACTION_ID_V1, method, path, body }),
            ...(body === undefined ? {} : { payload: body }) });
    const readRows = (token: string) => f.app.inject({ method: 'GET', url: PROFILE_ROWS_ROUTE_V1, headers: { authorization: `Bearer ${token}` } });
    return { ...f, rootAction: f.root, root, installed, installedToken, observed, createPreset, signed, readRows };
}

it('registers the signed Preset copy through the real CLI for the requester on another Account’s machine', async () => {
    const f = await setup();
    try {
        const receipt = await f.createPreset();
        const authorization = await f.withAccountProjection(f.root);
        const execute = createCliProfileActionExecuteV1({ credentials: { token: f.installedToken, encryption: null },
            serverId: authorization.binding.serverIdentityId, serverHttpBaseUrl: f.origin,
            callMachineAction: async () => { throw new Error('Preset registration has no machine RPC'); } });
        f.observed.length = 0;
        await expect(execute({ actionId: PROFILE_CREATE_ACTION_ID_V1, artifact: { artifactId: receipt.artifactId, revision } },
            { ...f.context(authorization), runtimeAccountId: f.installed.id })).resolves.toMatchObject({ ok: true, result: { status: 'updated' } });
        expect(f.observed.filter(request => request.credentials === 'signed')).toEqual([
            { path: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, status: 200, credentials: 'signed' },
            { path: PROFILE_RECORDS_ROUTE_V1, status: 200, credentials: 'signed' },
        ]);
        expect(f.observed.filter(request => request.credentials !== 'signed').every(request =>
            request.credentials === 'requester' && request.path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1)).toBe(true);
        expect((await f.readRows(f.presentUserToken)).json()).toMatchObject({ rows: [expect.objectContaining({ id: receipt.artifactId })] });
        expect((await f.readRows(f.installedToken)).json()).toMatchObject({ rows: [] });
    } finally { await f.app.close(); }
});

it('admits only own Preset row creation and currentness under signed Store adoption', async () => {
    const f = await setup(true);
    try {
        const { artifactId } = await f.createPreset();
        const tokenRoot = await f.rootAction(STORE_ADOPT_ACTION_ID_V1, storeInput, 'api_token');
        const read = await f.signed('GET', ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, undefined, tokenRoot);
        expect(read.statusCode, read.body).toBe(200);
        const write = await f.signed('POST', PROFILE_RECORDS_ROUTE_V1, row(artifactId), tokenRoot);
        expect(write.statusCode, write.body).toBe(200);
        const saved = write.json();
        expect(saved).toMatchObject({ status: 'updated' });

        const inlineId = randomUUID();
        const foreign = await f.createPreset({ asInstalled: true });
        const otherArtifactId = randomUUID();
        const header = { kind: PROMPT_DOC_ARTIFACT_KIND_V2, title: 'A prompt' };
        expect(await createArtifact({ artifactId: otherArtifactId, actorUserId: f.account.id, kind: tryDeriveArtifactStoredKindV1(header),
            header: decodeBase64(encodePlainArtifactStoredContent(header)),
            body: decodeBase64(encodePlainArtifactStoredContent({ body: 'A prompt' })),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        const refused = [
            ['inline definition', row(inlineId, StoredLaunchProfileV2Schema.parse(preset(inlineId).profile))],
            ['foreign Artifact', row(foreign.artifactId)],
            ['another Artifact kind', row(otherArtifactId)],
            ['update', { ...row(artifactId), operation: 'update', expectedRevision: saved.revision }],
            ['delete', { id: artifactId, operation: 'remove', expectedRevision: saved.revision, content: null, referencedSavedSecretIds: [] }],
        ] as const satisfies readonly (readonly [string, ProfileRowMutationV1])[];
        for (const [label, body] of refused) {
            const response = await f.signed('POST', PROFILE_RECORDS_ROUTE_V1, body);
            expect(response.statusCode, label).toBe(401);
            expect(response.json(), label).toMatchObject({ authorizationRefusal: 'verification_purpose' });
        }
        for (const path of ['/v2/account/settings', PROFILE_ROWS_ROUTE_V1]) {
            expect((await f.signed('GET', path)).statusCode, path).toBe(401);
        }
    } finally { await f.app.close(); }
});

it('keeps target-scoped tokens from registering a Profile under signed Store adoption', async () => {
    const f = await setup();
    try {
        const response = await f.app.inject({ method: 'POST',
            url: bindExternalActionExecutionAuthorizationHttpPathV1(STORE_ADOPT_ACTION_ID_V1),
            headers: { authorization: `Bearer ${f.pat.token}` },
            payload: { v: 1, machineId: f.machine.id, envelope: { v: 1, requestId: randomUUID(),
                target: { kind: 'machine', machineId: f.machine.id }, input: storeInput } } });
        expect(response.statusCode).toBe(403);
        expect(response.json()).toMatchObject({ error: 'credential_scope_denied' });
    } finally { await f.app.close(); }
});

it('still copies a Preset on a host without a Profile action port', async () => {
    const f = await setup();
    try {
        const profile = preset('published-preset');
        const artifactAction = createCliArtifactActions({
            store: createAccountArtifactStore({ credentials: { token: f.presentUserToken, encryption: null },
                getAccountEncryptionMode: async () => 'plain' }),
            beforeDelete: async () => { throw new Error('Add cannot delete an Artifact'); },
            resolvePublishCaller: async () => null,
        });
        const artifactId = randomUUID();
        const execute = createActionExecutor({ ...createUnavailableActionTransportDeps(), randomUUID: () => artifactId,
            artifactAction, registryActionExecute: async () => ({ item: {
                fetchedAt: 1, summary: { ...storeInput.source, kind: 'launchProfile', title: profile.profile.name },
                payload: { kind: 'launchProfile', version: storeInput.source.version, artifactKind: LAUNCH_PROFILE_ARTIFACT_KIND_V1,
                    header: buildLaunchProfileArtifactHeaderV1(profile), body: JSON.stringify(profile) },
            } }),
        });
        const result = await runWithServerHttpBaseUrl(f.origin, () => execute.execute(STORE_ADOPT_ACTION_ID_V1, storeInput,
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: f.root.binding.serverIdentityId, runtimeAccountId: f.account.id }));
        expect(result.ok, result.ok ? undefined : JSON.stringify(result)).toBe(true);
        expect(result).toMatchObject({ result: { artifactId } });
        expect(await db.artifact.findFirst({ where: { id: artifactId, accountId: f.account.id }, select: { id: true } })).toEqual({ id: artifactId });
    } finally { await f.app.close(); }
});
