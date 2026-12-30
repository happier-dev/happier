import { randomBytes, randomUUID } from 'node:crypto';

import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';

import {
    BROKER_JOBS_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealSavedSecretResourceStoredContentV1, SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { DeploymentTargetHostedCheckInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { projectHostedDeploymentInspectionOperands } from '@happier-dev/protocol/deployments/deploymentTargetInspectionV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { Pool } from 'pg';
import { expect, it, vi } from 'vitest';

import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readPlatformDeploymentContributionKey, readPlatformDeploymentTarget } from '@/app/workers/platformTargetRole';
import { db } from '@/storage/db';
import { inTx, TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import {
    prepareInstalledBrokerEntry, prepareInstalledBrokerPress, prepareInstalledBrokerWithdrawal, verifyInstalledBrokerWithdrawalReceipt,
} from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';
import { hostedTargetChecks, hostedTargetOptions, normalEnvironment, repository, tokenValue, vercel } from '../hostedDeploymentTargetRead.testFixture';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

it('uses the pinned Saved Secret revision for provider reads through its issuing Home and refuses its withdrawn entry', async () => {
    const submitToken = randomBytes(32).toString('base64url');
    const origin = 'https://broker.example.test';
    const home = await createLightSqliteHarness({
        initAuth: true,
        tempDirPrefix: 'broker-saved-secret-',
        env: {
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: origin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
        },
    });
    try {
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Missing fixture Home identity');
        const brokerId = 'private-broker';
        const keyId = 'broker-saved-secret-key';
        const proofLifetimeMs = 55_000;
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const recoverySecret = randomBytes(32);
        const pqSigningPublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
        const { id: accountId } = await db.account.create({
            data: { encryptionMode: 'e2ee', pqSigningPublicKey: Buffer.from(pqSigningPublicKey) },
        });
        const { id: otherAccountId } = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
        const otherToken = await createAccountTokenForTests(otherAccountId, { kind: 'account', authority: 'present_user' });
        const authority = {
            homeId, accountId, isCurrent: () => true,
            credentials: { token, secret: encodeBase64(recoverySecret, 'base64url') },
        };
        const resourceId = randomUUID();
        const prepare = (revision: number, id = resourceId) => prepareInstalledBrokerEntry(authority, {
            brokerId, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
            entry: {
                entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'savedSecret',
                ref: { savedSecret: id, revision }, settings: {}, destination: null,
            },
            secret: tokenValue,
        });
        const original = await prepare(1);
        const rotated = await prepare(2);
        expect(original?.signedEntry.entry.ref).toEqual({ savedSecret: resourceId, revision: 1 });
        expect(rotated?.signedEntry.entry.ref).toEqual({ savedSecret: resourceId, revision: 2 });
        if (!original || !rotated) throw new Error('Expected the App to sign both Saved Secret revisions');
        const brokerDb = await createBrokerTestDatabase();
        try {
            const fetchProvider = vi.fn<typeof fetch>();
            const broker = await createPrivateDeploymentBroker({
                fetchProvider, resolveProviderAddresses: async () => ['93.184.215.14'],
                databaseUrl: brokerDb.url, brokerId, proofLifetimeMs,
                key: { keyId, publicKey, privateKey }, submissionTokens: [{ homeId, token: submitToken }],
            });
            const homeApi = createAuthenticatedTestApp({ authentication: 'real' });
            registerHomeBrokerRoutes(homeApi);
            registerDeploymentRoutes(homeApi);
            registerSavedSecretResourceRoutes(homeApi);
            const sendToBroker: typeof fetch = async (target, init) => {
                const url = new URL(String(target));
                expect(url.origin).toBe(origin);
                const result = await broker.app.inject({
                    method: 'POST', url: url.pathname, headers: Object.fromEntries(new Headers(init?.headers)),
                    payload: String(init?.body),
                });
                return new Response(result.body, { status: result.statusCode });
            };
            const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(sendToBroker);
            const send = (url: string, payload: object, bearer = token) => homeApi.inject({
                method: 'POST', url, headers: { authorization: `Bearer ${bearer}` }, payload,
            });
            try {
                const changedRevision = {
                    ...original.enrollment,
                    entry: { ...original.enrollment.entry, ref: { savedSecret: resourceId, revision: 2 } },
                };
                expect((await send(HOME_BROKER_ENTRIES_PATH_V1, changedRevision)).statusCode).toBe(403);
                expect((await send(HOME_BROKER_ENTRIES_PATH_V1, original.enrollment, otherToken)).statusCode).toBe(403);
                for (const entry of [original, rotated]) {
                    const response = await send(HOME_BROKER_ENTRIES_PATH_V1, entry.enrollment);
                    expect(response.statusCode).toBe(201);
                    expect(response.json()).toEqual({ ok: true, entryDigest: entry.entryDigest });
                    expect(response.body).not.toContain('fixture-provider-credential');
                }
                const selection = {
                    serverId: homeId, projectSourceId: randomUUID(), controllerMachineId: null,
                    hostedCredential: { resourceId, resourceRevision: 2 },
                };
                const sendRead = (payload: object) => broker.app.inject({
                    method: 'POST', url: BROKER_JOBS_PATH_V1,
                    headers: { authorization: `Bearer ${submitToken}` }, payload,
                });
                const signRead = async (input: unknown, entry = rotated) => {
                    const job = await prepareInstalledBrokerPress(authority, {
                        brokerId, proofLifetimeMs, entries: [entry], actionId: DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, input: StrictJsonValueSchema.parse(input),
                    });
                    if (!job) throw new Error('Expected the App to sign the target read');
                    return job;
                };
                for (const { target, fields, origin: providerOrigin, respond, calls, providerResourceId } of hostedTargetChecks) {
                    fetchProvider.mockReset().mockImplementation(async (url, init) => {
                        expect(new URL(String(url)).origin).toBe(providerOrigin);
                        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${tokenValue}`);
                        return Response.json(respond(new URL(String(url)).pathname));
                    });
                    const key = readPlatformDeploymentContributionKey(target.pluginId, target.localId);
                    if (!key) throw new Error('Expected a hosted target');
                    const request = DeploymentTargetHostedCheckInputV1Schema.parse({ ...selection, target, fields,
                        ...(target.pluginId === vercel.target.pluginId ? { branch: 'main' } : {}),
                    });
                    const job = await signRead({ kind: 'check', selection: request, operands: projectHostedDeploymentInspectionOperands({
                        selection: request, requesterAccountId: accountId, environment: undefined,
                        repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/backend' },
                        target: readPlatformDeploymentTarget(key),
                    }) });
                    const response = await sendRead(job);
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ ok: true, result: { kind: 'ready', provider: {
                        providerIdentity: { providerResourceId },
                    } } });
                    expect(response.body).not.toContain(tokenValue);
                    expect(fetchProvider).toHaveBeenCalledTimes(calls);
                }
                for (const { target, fields, fieldPath, origin: providerOrigin, path, upstream, value } of hostedTargetOptions) {
                    fetchProvider.mockReset().mockImplementation(async (url, init) => {
                        expect(new URL(String(url)).origin).toBe(providerOrigin);
                        expect(new URL(String(url)).pathname).toBe(path);
                        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${tokenValue}`);
                        return Response.json(upstream);
                    });
                    const job = await signRead({ kind: 'options', selection: { ...selection, target, fields, fieldPath } });
                    const response = await sendRead(job);
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ ok: true, result: { options: expect.arrayContaining([expect.objectContaining({ value })]) } });
                    expect(response.body).not.toContain(tokenValue);
                    expect(fetchProvider).toHaveBeenCalledTimes(path === null ? 0 : 1);
                }
                const option = hostedTargetOptions[0]!;
                const optionsInput = { kind: 'options', selection: { ...selection, target: option.target, fields: option.fields, fieldPath: option.fieldPath } };
                const options = await signRead(optionsInput);
                fetchProvider.mockReset().mockResolvedValue(Response.json(option.upstream));
                const afterMetadataEdit = await sendRead(await signRead(optionsInput, original));
                expect(afterMetadataEdit.statusCode, afterMetadataEdit.body).toBe(200);
                fetchProvider.mockReset();
                const invalid = [
                    await sendRead(await signRead({
                        ...optionsInput,
                        selection: { ...optionsInput.selection, hostedCredential: { resourceId: randomUUID(), resourceRevision: 2 } },
                    }, original)),
                    await send(HOME_BROKER_JOBS_PATH_V1, options),
                    await sendRead({ ...options, input: { kind: 'options', selection: { ...optionsInput.selection, fieldPath: 'projectId' } } }),
                    await sendRead({ input: options.input }),
                ];
                expect(invalid.map(response => response.statusCode)).toEqual([403, 403, 403, 403]);
                expect(fetchProvider).not.toHaveBeenCalled();
                const candidates = await Promise.all(Array.from({ length: 20 }, async (_, index) => {
                    const id = randomUUID();
                    const entry = await prepare(1, id);
                    if (!entry) throw new Error('Expected the App to sign the candidate entry');
                    return {
                        entry,
                        candidate: {
                            entryDigest: entry.entryDigest, target: vercel.target,
                            operands: {
                                v: 1, serverId: homeId, environmentId: randomUUID(), expectedRevision: 1,
                                targetLinkId: randomUUID(), expectedTargetLinkRevision: 1,
                                credentialPrincipal: {
                                    kind: 'account', accountId,
                                    purpose: { consumer: { pluginId: vercel.target.pluginId, localId: 'targets-inspect-v1' }, purpose: 'deploy.manage' },
                                    target: { kind: 'hosted', hostedCredential: { resourceId: id, resourceRevision: 1 } },
                                },
                                providerIdentity: { providerAccountId: 'team_exact', providerResourceId: `prj_${index}`, providerEnvironment: 'production' },
                                providerEnvironment: normalEnvironment,
                            },
                        },
                    };
                }));
                for (const { entry } of candidates) {
                    const enrolled = await send(HOME_BROKER_ENTRIES_PATH_V1, entry.enrollment);
                    expect(enrolled.statusCode).toBe(201);
                }
                const headSha = 'a'.repeat(40);
                const signPreview = async (count: number, replaceDigest = false) => {
                    const selected = candidates.slice(0, count);
                    const candidateInputs = selected.map(({ candidate }, index) => index === 0 && replaceDigest
                        ? { ...candidate, entryDigest: original.entryDigest } : candidate);
                    const job = await prepareInstalledBrokerPress(authority, {
                        brokerId, proofLifetimeMs, entries: selected.map(({ entry }) => entry),
                        actionId: DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1,
                        input: StrictJsonValueSchema.parse({
                            kind: 'findPreview', candidates: candidateInputs,
                            repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/backend' },
                            selector: { pullRequestNumber: 42, headBranch: 'feat/preview', headSha },
                        }),
                    });
                    if (!job) throw new Error('Expected the App to sign the preview lookup');
                    return job;
                };
                fetchProvider.mockImplementation(async (url, init) => {
                    const parsed = new URL(String(url));
                    expect(parsed.origin).toBe('https://api.vercel.com');
                    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${tokenValue}`);
                    const projectId = parsed.searchParams.get('projectId');
                    return Response.json({ deployments: [{
                        uid: `dpl_${projectId}`, url: `${projectId}.vercel.app`, readyState: 'READY', target: 'preview',
                        meta: { githubPrId: '42', githubCommitSha: headSha },
                    }] });
                });
                const query = vi.spyOn(Pool.prototype, 'query');
                try {
                    const counts = [];
                    for (const count of [2, 20]) {
                        const job = await signPreview(count);
                        const statements = query.mock.calls.length;
                        fetchProvider.mockClear();
                        const response = await sendRead(job);
                        expect(response.statusCode, response.body).toBe(200);
                        expect(response.json()).toMatchObject({ ok: true, result: candidates.slice(0, count).map(({ candidate }, index) => ({
                            environmentId: candidate.operands.environmentId, targetLinkId: candidate.operands.targetLinkId,
                            result: { kind: 'matched', providerDeploymentId: `dpl_prj_${index}` },
                        })) });
                        expect(response.body).not.toContain(tokenValue);
                        expect(fetchProvider).toHaveBeenCalledTimes(count);
                        counts.push(query.mock.calls.length - statements);
                    }
                    expect(counts).toEqual([1, 1]);
                    fetchProvider.mockClear();
                    const unpinned = await sendRead(await signPreview(2, true));
                    expect(unpinned.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                    expect(fetchProvider).not.toHaveBeenCalled();
                } finally {
                    query.mockRestore();
                }
                const ledger = await brokerDb.database.query('SELECT operation_id FROM broker_operation');
                expect(ledger.rows).toHaveLength(0);
                const dataKey = randomBytes(32);
                const secret = { v: 1 as const, name: 'Deployment key', kind: 'token' as const, value: tokenValue };
                const { signedEntry, entryDigest } = original;
                const currentContent = sealSavedSecretResourceStoredContentV1({ mode: 'e2ee', resourceId, resourceDataKey: dataKey,
                    randomBytes, content: { ...secret, brokerEntry: { signedEntry, entryDigest } } });
                await db.savedSecretResource.create({ data: {
                    id: resourceId, ownerAccountId: accountId, displayName: '', kind: secret.kind, encryptionMode: 'e2ee', revision: 1,
                    storedContent: encodeSensitiveContentForAtRestStorage({ contentMode: 'e2ee',
                        keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'], content: currentContent,
                        contentSchema: SavedSecretResourceStoredContentV1Schema }),
                } });
                const createSource = (ownerAccountId: string) => inTx(tx => createProjectSourceInTx(tx, ownerAccountId, {
                    serverId: homeId, requestKey: randomUUID(), name: 'Hosted target source', audience: [], repository,
                }));
                const ownerSource = await createSource(accountId);
                const otherSource = await createSource(otherAccountId);
                if (!ownerSource.ok || !otherSource.ok) throw new Error('Expected Git sources');

                fetchProvider.mockClear();
                const beforeChecks = relay.mock.calls.length;
                for (const [source, bearer, pinRevision, status, code] of [
                    [ownerSource, token, 1, 403, 'broker_signer_unavailable'],
                    [ownerSource, token, 2, 403, 'deployment_access_denied'],
                    [otherSource, otherToken, 1, 403, 'deployment_access_denied'],
                    [ownerSource, otherToken, 1, 404, 'deployment_unavailable'],
                ] as const) {
                    const response = await homeApi.inject({
                        method: 'POST', url: '/v1/deployments/targets/check',
                        headers: { authorization: `Bearer ${bearer}`, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' },
                        payload: { ...selection, ...vercel, projectSourceId: source.source.id,
                            hostedCredential: { resourceId, resourceRevision: pinRevision } },
                    });
                    expect(response.statusCode, response.body).toBe(status);
                    expect(response.json()).toMatchObject({ ok: false, errorCode: code });
                }
                expect(relay.mock.calls).toHaveLength(beforeChecks);
                expect(fetchProvider).not.toHaveBeenCalled();

                const updatePath = SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update'];
                const update = { resourceId, expectedRevision: 1, kind: secret.kind,
                    storedContent: sealSavedSecretResourceStoredContentV1({ mode: 'e2ee', resourceId, content: secret, resourceDataKey: dataKey, randomBytes }) };
                const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - proofLifetimeMs - 1);
                const withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
                    brokerId, proofLifetimeMs, entry: original,
                    wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                }).finally(() => clock.mockRestore());
                if (!withdrawal) throw new Error('Expected owner-signed withdrawal');
                const beforeWithdrawal = relay.mock.calls.length;
                // The normal public Broker relay may not bypass the Saved Secret mutation authority.
                expect((await send(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal)).statusCode).toBe(403);
                const unsigned = await send(updatePath, update);
                expect(unsigned.statusCode, unsigned.body).toBe(403);
                expect(unsigned.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                const stale = await send(updatePath, { ...update, expectedRevision: 0, brokerWithdrawal: withdrawal });
                expect(stale.json()).toEqual({ error: 'resource_changed' });
                expect(relay.mock.calls).toHaveLength(beforeWithdrawal);
                // Losing the Broker reply cannot be interpreted as a committed Home write.
                relay.mockImplementationOnce(async (target, init) => {
                    const acknowledged = await sendToBroker(target, init);
                    expect(acknowledged.status).toBe(200);
                    expect(await verifyInstalledBrokerWithdrawalReceipt(authority, withdrawal, await acknowledged.json())).toBe(true);
                    return Response.json({
                        ok: false, errorCode: 'broker_operation_outcome_uncertain', error: 'broker_operation_outcome_uncertain',
                    }, { status: 503 });
                });
                const unacknowledged = await send(updatePath, { ...update, brokerWithdrawal: withdrawal });
                expect(unacknowledged.statusCode, unacknowledged.body).toBe(503);
                expect(unacknowledged.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_outcome_uncertain' });
                expect(await db.savedSecretResource.findUnique({ where: { id: resourceId } })).toMatchObject({ revision: 1 });
                const atBroker = Promise.withResolvers<void>();
                const releaseBroker = Promise.withResolvers<void>();
                relay.mockImplementationOnce(async (target, init) => {
                    atBroker.resolve();
                    await releaseBroker.promise;
                    return await sendToBroker(target, init);
                });
                const transaction = db.$transaction;
                let writeAttempts = 0;
                // Simulate a serialization failure at the DB boundary after the real write
                // callback. The first attempt rolls back and the retry runs on a fresh transaction.
                db.$transaction = new Proxy(transaction, { apply(target, receiver, args: unknown[]) {
                    const [work, options] = args;
                    if (typeof work !== 'function') return Reflect.apply(target, receiver, args);
                    return Reflect.apply(target, receiver, [async (tx: Tx) => {
                        const wrapped: { result: unknown } = await work(tx);
                        const { result } = wrapped;
                        if (result && typeof result === 'object' && 'value' in result && result.value
                            && typeof result.value === 'object' && 'resourceId' in result.value && result.value.resourceId === resourceId
                            && ++writeAttempts === 1) {
                            throw new TransactionReplayRequiredError('transaction-account-audience-changed');
                        }
                        return wrapped;
                    }, options]);
                } });
                const callsBeforeRetry = relay.mock.calls.length;
                const response = send(updatePath, { ...update, brokerWithdrawal: withdrawal });
                let siblingWrite: Promise<unknown> | undefined;
                try {
                    await Promise.race([atBroker.promise, response.then(result => {
                        throw new Error(`The Home completed before requesting the Broker: ${result.body}`);
                    })]);
                    let siblingCommitted = false;
                    siblingWrite = inTx(tx => tx.account.update({ where: { id: otherAccountId },
                        data: { settingsVersion: { increment: 1 } } })).then(() => { siblingCommitted = true; });
                    await vi.waitFor(() => expect(siblingCommitted).toBe(true), { timeout: 1_000 }).catch(error => {
                        expect.soft(siblingCommitted, String(error)).toBe(true);
                    });
                } finally {
                    releaseBroker.resolve();
                    try {
                        await Promise.all([response, siblingWrite]);
                    } finally {
                        db.$transaction = transaction;
                    }
                }
                const ended = await response;
                expect(ended.statusCode, ended.body).toBe(200);
                const result = ended.json();
                expect(result).toMatchObject({ resourceId, revision: 2 });
                expect(await verifyInstalledBrokerWithdrawalReceipt(authority, withdrawal, result.brokerWithdrawalReceipt)).toBe(true);
                expect(await verifyInstalledBrokerWithdrawalReceipt(authority, withdrawal, undefined)).toBe(false);
                expect(writeAttempts).toBe(2);
                expect(relay.mock.calls).toHaveLength(callsBeforeRetry + 1);
                const oldRead = await signRead({
                    ...optionsInput, selection: { ...optionsInput.selection, hostedCredential: { resourceId, resourceRevision: 1 } },
                }, original);
                expect((await sendRead(oldRead)).json()).toMatchObject({
                    ok: false, errorCode: 'broker_credential_withdrawn',
                });
                expect(fetchProvider).not.toHaveBeenCalled();
            } finally {
                relay.mockRestore();
                await homeApi.close();
                await broker.close();
            }
        } finally {
            await brokerDb.close();
        }
    } finally {
        await home.close();
    }
});
