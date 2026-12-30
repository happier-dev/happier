import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openMachineSessionSecretGrantV1, SessionLentAccountsResponseV1Schema, SessionSecretGrantRequestV1Schema, type SessionSecretGrantRequestV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, type ProjectAccountWorkspaceRefV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { ProjectAccountWorkspaceRefKeyV1 } from '@happier-dev/protocol/projects/workspaceRefKeyV1';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { computeSessionKeyDigestV1, createSessionOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createDefaultWorkspaceExecutionSettingsV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';
import { sealWorkspaceExecutionConfigContentV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigClientV1';
import { buildWorkspaceExecutionConfigRowIdV1, WORKSPACE_EXECUTION_CONFIG_ROUTE_V1, WorkspaceExecutionConfigReadRequestV1Schema, WorkspaceExecutionConfigReadResponseV1Schema } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1';
import { installationRecipientAnswerFixture, installationXWingSeedFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';

import { createSessionFixture, standardCleanup } from '@/dev/testkit';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { createServedHomeAccountToken, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createSessionDataKeyCipher } from '@/sync/encryption/sessionDataKeyCipher';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);

let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
afterEach(async () => {
    await standardCleanup();
    const { Modal } = await import('@/modal');
    Modal.hideAll();
    vi.mocked(Modal.alert).mockClear();
    retireActiveServerAccountScopeLifetime();
    await home?.dispose();
    home = undefined;
    vi.unstubAllGlobals();
});

async function mountPicker(keyState: 'plain' | 'e2ee' | 'missing' | 'legacy-plain') {
    const accountMode = keyState === 'plain' ? 'plain' : 'e2ee';
    const { Modal, ModalProvider } = await import('@/modal');
    const { presentSessionProjectPicker } = await import('./SessionProjectPicker');
    const sessionId = 'running-session';
    const homeId = 'srv_session_project_picker';
    const machineId = 'shared-machine';
    const grantPath = `/v1/sessions/${sessionId}/machine-secret-grants`;
    const { publicKey } = deriveEd25519KeyPair(new Uint8Array(32).fill(7));
    const installationKeys = installationRecipientAnswerFixture({ publicKey });
    const placement = { machineId, installationId: installationKeys.installationId };
    const custodianAccountId = 'owner';
    const accountSecret = new Uint8Array(32).fill(17);
    const contentRoot = deriveAccountContentRootV2(accountSecret);
    const sessionKey = new Uint8Array(32).fill(23);
    const session = createSessionFixture({ id: sessionId, active: true, encryptionMode: keyState === 'legacy-plain' ? 'plain' : accountMode,
        ...(keyState === 'missing' ? { encryptedContentAvailability: 'encrypted_content_unavailable' } : {}) });
    const accountSealing = accountMode === 'e2ee' ? {
        mode: 'e2ee' as const, material: { type: 'contentRoot' as const, contentRoot },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), randomBytes: getRandomBytes,
    } : null;
    const encryptedRows = accountSealing ? createProjectAccountRowCipherV1(accountSealing) : null;
    const encryptedSession = async () => {
        const metadata = { path: '/storefront', host: 'fixture', machineId };
        const owner = createSessionOwnerMetadataV1({ metadata });
        if (!owner.ok) throw new Error('Expected owner metadata');
        return V2SessionByIdResponseSchema.parse({ session: {
            ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, metadata }),
            encryptionMode: 'e2ee',
            metadata: await createSessionDataKeyCipher(sessionKey).seal({ v: 1, summary: { text: 'Notes', updatedAt: 1 } }),
            ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                material: { type: 'legacy', secret: accountSecret },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                ownerMetadata: { ...owner.ownerMetadata, sessionId, sessionKeyDigest: computeSessionKeyDigestV1(sessionId, sessionKey) },
                randomBytes: getRandomBytes,
            }),
            dataEncryptionKey: keyState === 'missing' ? null : encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                suite: 'self', purpose: 'session', contentRoot, dataKey: sessionKey, randomBytes: getRandomBytes,
            })),
        } });
    };
    const detail = session.encryptionMode === 'e2ee' ? await encryptedSession() : createPlainSessionByIdResponseFixture(session);
    const signedInstallation = async () => {
        const recoverySecret = new Uint8Array(32).fill(31);
        const { projection: custodianRecipient } = await makeSignedAccountResourceRecipient({
            homeId, accountId: custodianAccountId, recoverySecret, incumbentSigningSeed: recoverySecret,
            pqSigningSeed: deriveAccountSigningSeedV2(recoverySecret),
        });
        const installationBinding = await signMachineInstallationBindingV1({
            recoverySecret, randomBytes: getRandomBytes,
            accountMlDsa65Pk: custodianRecipient.signedXWingRecipient.binding.mlDsa65Pk,
            payload: { v: 1, homeId, accountId: custodianAccountId, ...placement,
                installationEd25519Pk: installationKeys.installationPublicKey, installationXWingPk: installationKeys.installationXWingPublicKey },
        });
        if (!installationBinding) throw new Error('Expected the signed installation fixture');
        return { ...installationKeys, accessClass: 'restricted' as const, custodianRecipient, installationBinding };
    };
    const installation = accountSealing ? await signedInstallation() : { ...installationKeys, accessClass: 'full' as const };
    const sessionReads: string[] = [];
    const settings = { ...createDefaultWorkspaceExecutionSettingsV1(), services: { preview: {
        runsOn: { kind: 'primary' as const }, unavailable: 'fail' as const,
    } } };
    let serverId = '';
    let currentRefId: string | null = 'existing';
    const writes: Array<Readonly<{ home: string; accountId: string | null; write: SessionSecretGrantRequestV1 }>> = [];
    const keyOf = (id: string): ProjectAccountWorkspaceRefKeyV1 => ({ kind: 'workspace-ref', serverId, id });
    const newCheckout = (): ProjectAccountWorkspaceRefV1 => ({
        id: 'next', serverId, machineId, rootPath: '/workbench', label: 'Workbench', projectKey: 'workbench', createdAtMs: 1,
    });
    home = await serveActionHomes({
        homes: [
            { key: 'b', serverUrl: 'https://other-session-project-picker.test', serverIdentityId: 'srv_other_session_project_picker', accountId: 'other-guest' },
            { key: 'a', serverUrl: 'https://session-project-picker.test', serverIdentityId: homeId, accountId: 'guest',
                accountMode, ...(accountMode === 'e2ee' ? { credentials: {
                    token: createServedHomeAccountToken('guest'), secret: Buffer.from(accountSecret).toString('base64url'),
                } } : {}) },
        ],
        route(request) {
            if (request.path === grantPath && request.method === 'POST') {
                const write = SessionSecretGrantRequestV1Schema.parse(request.body);
                writes.push({ home: request.home, accountId: request.accountId, write });
                if (request.home !== 'a' || request.accountId !== 'guest' || write.operation !== 'set' || write.project === undefined) {
                    return Response.json({ ok: false, error: 'grant_invalid' });
                }
                currentRefId = write.project?.id ?? null;
                return Response.json({ ok: true, grants: [] });
            }
            if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
            if (request.home !== 'a' || request.accountId !== 'guest') return;
            if (request.path === `/v2/sessions/${sessionId}`) {
                sessionReads.push(request.home);
                return Response.json(detail);
            }
            if (request.path === `${WORKSPACE_EXECUTION_CONFIG_ROUTE_V1}/read`) {
                const { address } = WorkspaceExecutionConfigReadRequestV1Schema.parse(request.body);
                if (address.serverId !== serverId || address.refId !== 'next') return Response.json({ status: 'absent' });
                return Response.json(WorkspaceExecutionConfigReadResponseV1Schema.parse({
                    status: 'present', revision: 1, content: accountSealing
                        ? sealWorkspaceExecutionConfigContentV1({
                            ...accountSealing, rowId: buildWorkspaceExecutionConfigRowIdV1(address), value: settings,
                        })
                        : { t: 'plain', v: settings },
                }));
            }
            if (request.path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) {
                if (!serverId) return Response.json({ error: 'unavailable' }, { status: 503 });
                const rows = createPlainProjectAccountRowListFixture({
                    workspaceRefs: [
                        { id: 'existing', serverId, machineId, rootPath: '/storefront', label: 'Storefront', projectKey: 'storefront', createdAtMs: 1 },
                        newCheckout(),
                        { id: 'elsewhere', serverId, machineId: 'different-machine', rootPath: '/elsewhere', label: 'Other Machine Project',
                            projectKey: 'different', createdAtMs: 1 },
                    ],
                });
                if (!encryptedRows) return Response.json(rows);
                return Response.json({ ...rows, rows: rows.rows.map(row => {
                    if (row.content?.t !== 'plain') throw new Error('Expected a plain Project fixture row');
                    return { ...row, content: encryptedRows.seal(row.content.v) };
                }) });
            }
            if (request.path === `${grantPath}/lent` && request.url.searchParams.get('project') === '1') {
                return Response.json(SessionLentAccountsResponseV1Schema.parse({
                    lent: null,
                    projectSelection: { homeId, ...placement, installation, custodianAccountId,
                        hasProject: currentRefId !== null, workspaceRef: currentRefId ? keyOf(currentRefId) : null },
                }));
            }
        },
    });
    const server = home.homes.a!;
    serverId = server.id;
    publishAppliedActiveServerSnapshot({ serverId, serverUrl: server.serverUrl, generation: 0 });
    const screen = await renderMountedCurrentUiContext(<ModalProvider />);
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the guest Account to be restored');
    const open = () => act(async () => presentSessionProjectPicker({ session, lifetime }));
    const currentSubtitle = () => screen.findByType('ModalChromeFacts').props.chrome.subtitle;
    const optionId = (id: string) => `session-project-picker.list:session-project-picker:option:${id}`;
    const projectOptionId = (projectKey: string) => optionId(JSON.stringify({ serverId, projectKey }));
    const removeId = optionId('remove');

    return { screen, open, currentSubtitle, projectOptionId, removeId, writes, sessionReads, settings, sessionId,
        homeId, serverId, placement, keyOf, newCheckout, publicKey, sessionKey,
        diagnostics: () => JSON.stringify({
            text: screen.getTextContent(), alerts: vi.mocked(Modal.alert).mock.calls.map(args => args.slice(0, 2)),
            requests: home?.requests.map(({ home, method, path }) => ({ home, method, path })),
        }),
    };
}

async function selectWorkbench(picker: Awaited<ReturnType<typeof mountPicker>>, sessionCipher: ReturnType<typeof createSessionDataKeyCipher> | null) {
    const { screen, projectOptionId, writes, settings, sessionId, homeId, serverId,
        placement, keyOf, newCheckout, publicKey, diagnostics } = picker;
    await screen.pressByTestIdAsync(projectOptionId('workbench'));
    await waitForHomeGovernance(() => {
        expect(writes, diagnostics()).toEqual([{ home: 'a', accountId: 'guest', write: {
            operation: 'set', sessionId, ...placement, project: keyOf('next'), grants: [{
                v: 1, kind: 'session', sessionId, ...placement, credential: { kind: 'startProject', workspaceRef: keyOf('next') },
                sealedContent: expect.any(String),
            }],
        } }]);
        expect(screen.findAllByType('ModalChromeFacts')).toHaveLength(0);
    });
    const selected = writes[0]?.write;
    const grant = selected?.operation === 'set' && selected.grants[0];
    if (!grant) throw new Error('Expected the Project grant');
    const { label: _deviceOnlyLabel, ...sentCheckout } = newCheckout();
    const opener = { issuer: { homeId, accountId: 'guest' }, grant, sessionId, ...placement,
        installationXWingSeed: installationXWingSeedFixture(publicKey) };
    if (sessionCipher) await expect(openMachineSessionSecretGrantV1({ ...opener, sessionCipher: null })).resolves.toBeNull();
    await expect(openMachineSessionSecretGrantV1({ ...opener, sessionCipher })).resolves.toEqual({
        kind: 'startProject', project: { rows: { workspaceRefs: [sentCheckout], setups: [{
            key: { kind: 'project-organization', serverId, projectKey: 'workbench' },
            value: { executionSettings: { next: settings } },
        }] } },
    });
}

it('shows the current Project and replaces or removes it with one press on the Session Home', async () => {
    const picker = await mountPicker('plain');
    const { screen, open, currentSubtitle, projectOptionId, removeId, writes, sessionId, placement } = picker;
    await open();
    await waitForHomeGovernance(() => {
        expect(currentSubtitle()).toContain('Storefront');
        expect(screen.findByTestId(projectOptionId('storefront'))?.props['aria-selected']).toBe(true);
        expect(screen.findByTestId(projectOptionId('workbench'))?.props['aria-selected']).toBe(false);
        expect(screen.findByTestId(removeId)).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('Other Machine Project');
    });
    expect(writes).toEqual([]);

    await selectWorkbench(picker, null);

    await open();
    await waitForHomeGovernance(() => {
        expect(currentSubtitle()).toContain('Workbench');
        expect(screen.findByTestId(projectOptionId('workbench'))?.props['aria-selected']).toBe(true);
        expect(screen.findByTestId(projectOptionId('storefront'))?.props['aria-selected']).toBe(false);
    });

    await screen.pressByTestIdAsync(removeId);
    await waitForHomeGovernance(() => {
        expect(screen.findAllByType('ModalChromeFacts')).toHaveLength(0);
        expect(writes).toHaveLength(2);
        expect(writes[1]).toEqual({ home: 'a', accountId: 'guest', write: {
            operation: 'set', sessionId, ...placement, project: null, grants: [],
        } });
    });

    await open();
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain('Storefront');
        expect(currentSubtitle()).toBeUndefined();
        expect(screen.findByTestId(removeId)).toBeNull();
    });
});

it('saves an encrypted Project grant that the guest installation can open only with the Session key', async () => {
    const picker = await mountPicker('e2ee');
    const { screen, open, currentSubtitle, projectOptionId, writes, sessionReads, sessionKey } = picker;
    await open();
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId(projectOptionId('workbench'))).not.toBeNull();
        expect(currentSubtitle()).toContain('Storefront');
    });
    expect(writes).toEqual([]);

    await selectWorkbench(picker, createSessionDataKeyCipher(sessionKey));
    expect(sessionReads).toEqual(['a']);
});

it('keeps the previous Project and reports a failed save when the encrypted Session has no key', async () => {
    const { screen, open, currentSubtitle, projectOptionId, writes, sessionReads, diagnostics } = await mountPicker('missing');
    await open();
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId(projectOptionId('workbench'))).not.toBeNull();
        expect(currentSubtitle()).toContain('Storefront');
    });

    await screen.pressByTestIdAsync(projectOptionId('workbench'));
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent(), diagnostics()).toContain(t('common.saveError'));
        expect(currentSubtitle()).toContain('Storefront');
        expect(screen.findByTestId(projectOptionId('storefront'))?.props['aria-selected']).toBe(true);
    });
    expect(sessionReads).toEqual(['a']);
    expect(writes).toEqual([]);
});

it('explains why a legacy plain Session cannot receive a Project from an encrypted Account', async () => {
    const { screen, open, projectOptionId, writes, diagnostics } = await mountPicker('legacy-plain');
    await open();
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent(), diagnostics()).toContain("This Session isn't encrypted, so a Project can't be brought into it");
        expect(screen.getTextContent()).not.toContain(t('common.retry'));
        expect(screen.findByTestId(projectOptionId('workbench'))).toBeNull();
    });
    expect(writes).toEqual([]);
});
