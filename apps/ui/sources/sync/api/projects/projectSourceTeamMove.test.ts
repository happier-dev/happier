import { describe, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import {
    AccountApiTokensCreateActionInputV1Schema,
    AccountApiTokensRevokeActionInputV1Schema,
    AccountApiTokenSummaryV1Schema,
    parseAccountApiTokenCredentialV1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { ProjectSourcesReadOutputV1Schema, ProjectSourceV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { encodeBase64 } from '@/encryption/base64';
import { presentApiTokenRevealModal } from '@/components/settings/apiTokens/showApiTokenCreateModal';
import { createProjectSourceTeamMoveDeps, type ProjectSourceTeamMoveReissuedApiToken } from './projectSourceTeamMove';

vi.mock('./projectSourceActions', () => ({
    createProjectSourceActionDeps: () => ({
        projectSourcesRead: async () => ProjectSourcesReadOutputV1Schema.parse({
            ok: true,
            canManage: true,
            canManageOwner: true,
            canManageSessionDefaults: true,
            source: ProjectSourceV1Schema.parse({
                id: 'source-app',
                revision: 5,
                name: 'App',
                createdByAccountId: 'account-owner',
                owner: { kind: 'team', teamId: 'team' },
                audience: [],
            }),
        }),
    }),
}));

vi.mock('./projectDeploymentDefaultsRead', () => ({
    readUiProjectDeploymentDefaults: async () => ({
        ok: true,
        projectSourceId: 'source-app',
        sourceRevision: 5,
        revision: 0,
        content: null,
    }),
}));

const mockedTokens: ReturnType<typeof AccountApiTokenSummaryV1Schema.parse>[] = [];

vi.mock('./projectSourceTeamAuthority', () => ({
    readProjectSourceTeamApiTokens: async () => ({
        kind: 'ready',
        tokens: [...mockedTokens],
    }),
}));

describe('projectSourceTeamMove CI token reissue', () => {
    it('seals E2EE encryption access, preserves parentTokenId, reveals credentials before revoking old tokens, and keeps bearers out of the result', async () => {
        const accountSecret = new Uint8Array(32).fill(17);
        const serverIdentityId = 'srv_e2ee_move_tokens';
        const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({
                accountEncryptionMode: 'e2ee',
                material: { type: 'legacy', secret: accountSecret },
            }).contentPublicKeyFingerprint,
        );
        const environment = createDeploymentEnvironmentHeaderV1({
            serverId: 'home-1',
            projectSourceId: 'source-app',
            deletedAtMs: 2000,
        });
        const detail = createDeploymentEnvironmentDetailV1({ environment });
        const rootTokenId = 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d';
        const childTokenId = 'ee03e74b-4aae-4a0a-81ee-1c23ddc4525d';
        const plainLabel = (tokenId: string, value: string) => projectPrivateLabelForRecipientV1({
            recipientAccountId: 'account-owner',
            stored: sealPrivateLabelV1({
                mode: 'plain',
                binding: { entity: 'account_api_token', field: 'label', id: tokenId },
                value,
            }),
        });
        const rootToken = AccountApiTokenSummaryV1Schema.parse({
            tokenId: rootTokenId,
            label: plainLabel(rootTokenId, 'CI E2EE root'),
            displayPrefix: 'hap_v1_dd03e74b',
            createdAt: '2026-08-22T12:00:00.000Z',
            lastUsedAt: null,
            expiresAt: null,
            hasEncryptionAccess: true,
            hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1,
            parentTokenId: null,
            activeChildCount: 1,
            embedConfig: null,
        });
        const childToken = AccountApiTokenSummaryV1Schema.parse({
            tokenId: childTokenId,
            label: plainLabel(childTokenId, 'CI child'),
            displayPrefix: 'hap_v1_ee03e74b',
            createdAt: '2026-08-22T12:00:00.000Z',
            lastUsedAt: null,
            expiresAt: '2027-01-01T00:00:00.000Z',
            hasEncryptionAccess: false,
            hasUnattendedTeamAccess: false,
            grant: API_TOKEN_FULL_GRANT_V1,
            parentTokenId: rootTokenId,
            activeChildCount: 0,
            embedConfig: null,
        });
        // Deliberately supply child before root to prove root-first creation ordering.
        mockedTokens.splice(0, mockedTokens.length, childToken, rootToken);

        const activeTokens = new Map([
            [rootTokenId, rootToken],
            [childTokenId, childToken],
        ]);
        const order: string[] = [];
        const revealed: ProjectSourceTeamMoveReissuedApiToken[] = [];

        const account = {
            serverId: 'home-1',
            endpointUrl: 'https://e2ee-move.test',
            serverIdentityId,
            accountId: 'account-owner',
            credentials: {
                token: 'token',
                secret: encodeBase64(accountSecret, 'base64url'),
            },
            credentialAuthorityKind: 'account',
            accountLifetime: {
                scope: { serverId: 'home-1', accountId: 'account-owner' },
                isCurrent: () => true,
            },
            assertCurrent: () => {},
            resolveAccountMode: async () => 'plain' as const,
            readBorrowedAccountEncryptionCurrentness: async () => ({
                mode: 'e2ee' as const,
                version: 1,
                signingKeyFingerprint: 'signing-fingerprint',
                contentKeyFingerprint,
                updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'available' as const },
            }),
            readArtifactContents: async (ids: readonly string[]) => ids.map((artifactId) => ({
                status: 'fulfilled' as const,
                value: {
                    artifactId,
                    revision: { headerVersion: 1, bodyVersion: 1 },
                    header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' },
                    body: JSON.stringify(detail.content),
                },
            })),
        } as unknown as Parameters<typeof createProjectSourceTeamMoveDeps>[0];

        const deps = createProjectSourceTeamMoveDeps(account, {
            deploymentAction: async (actionId) => {
                if (actionId === 'deployments.environments.list') return { ok: true, items: [environment], nextCursor: null };
                if (actionId === 'deployments.environments.get') {
                    return { ok: true, environment, targetLinks: [], retainedTargetLinkCleanupCompleteIds: [] };
                }
                if (actionId === 'deployments.receipts.list') return { ok: true, items: [], nextCursor: null };
                if (actionId === 'deployments.domains.list') return { ok: true, environmentId: environment.id,
                    revision: environment.revision, domains: [], nextCursor: null };
                throw new Error(`Unexpected deploymentAction: ${actionId}`);
            },
            machineAccessAction: async () => { throw new Error('Unexpected machineAccessAction'); },
            workflowAction: async () => ({ sets: [] }),
            canRevealApiToken: () => true,
            revealApiToken: async (item) => {
                // Old token must still be active while its replacement is revealed.
                expect(activeTokens.has(item.replacedTokenId)).toBe(true);
                order.push(`reveal:${item.label}`);
                revealed.push(item);
                return true;
            },
        });

        const moveInput = {
            serverId: 'home-1',
            sourceId: 'source-app',
            expectedRevision: 5,
            teamId: 'team',
            requestKey: 'e2ee-token-move',
        };
        const plan = await deps.prepareHostReviewedChildren!({
            actionId: 'projects.sources.moveToTeam',
            input: moveInput,
            context: { surface: 'ui' },
        });
        expect(plan, JSON.stringify(plan)).toMatchObject({ children: expect.any(Array) });

        const result = await deps.projectSourcesMoveToTeam!(
            moveInput,
            {
                surface: 'ui',
                hostReviewedChild: {
                    invoke: async ({ action, input }) => {
                        if (action === 'artifact.access.grants.set') {
                            const { artifactId } = input as { artifactId: string };
                            return { ok: true, result: { artifactId, ownerAccountId: 'account-owner', access: 'owner', changed: false, grants: [] } };
                        }
                        if (action === 'artifact.access.grants.remove') {
                            const { artifactId } = input as { artifactId: string };
                            return { ok: true, result: { artifactId, ownerAccountId: 'account-owner', access: 'owner', changed: false, grants: [] } };
                        }
                        if (action === 'account.apiTokens.create') {
                            const parsed = AccountApiTokensCreateActionInputV1Schema.parse(input);
                            const labelText = typeof parsed.label === 'string' ? parsed.label : 'sealed';
                            order.push(`create:${labelText}`);
                            const bearer = `hap_v1_${parsed.tokenId}_${encodeBase64(new Uint8Array(32).fill(7), 'base64url')}`;
                            const created = AccountApiTokenSummaryV1Schema.parse({
                                tokenId: parsed.tokenId,
                                label: plainLabel(parsed.tokenId, labelText),
                                displayPrefix: `hap_v1_${parsed.tokenId.slice(0, 8)}`,
                                createdAt: '2026-08-22T12:05:00.000Z',
                                lastUsedAt: null,
                                expiresAt: parsed.expiresAt ?? null,
                                hasEncryptionAccess: Boolean(parsed.encryption),
                                hasUnattendedTeamAccess: parsed.authorizeUnattendedTeamAccess === true,
                                grant: parsed.grant ?? API_TOKEN_FULL_GRANT_V1,
                                parentTokenId: parsed.parentTokenId ?? null,
                                activeChildCount: 0,
                                embedConfig: parsed.embedConfig ?? null,
                            });
                            activeTokens.set(created.tokenId, created);
                            return { ok: true, result: { token: bearer, apiToken: created } };
                        }
                        if (action === 'account.apiTokens.revoke') {
                            const parsed = AccountApiTokensRevokeActionInputV1Schema.parse(input);
                            order.push(`revoke:${parsed.tokenId === rootTokenId ? 'root' : 'child'}`);
                            return { ok: true, result: { revoked: activeTokens.delete(parsed.tokenId) } };
                        }
                        throw new Error(`Unexpected child action: ${action}`);
                    },
                },
            },
        );

        expect(result, JSON.stringify({ result, order })).toMatchObject({
            kind: 'completed',
            source: { owner: { kind: 'team', teamId: 'team' } },
        });
        expect(order).toEqual([
            'create:CI E2EE root',
            'reveal:CI E2EE root',
            'create:CI child',
            'reveal:CI child',
            'revoke:child',
            'revoke:root',
        ]);
        expect(revealed).toHaveLength(2);
        const [revealedRoot, revealedChild] = revealed;
        expect(revealedRoot!.apiToken.hasEncryptionAccess).toBe(true);
        expect(revealedRoot!.apiToken.parentTokenId).toBeNull();
        expect(revealedRoot!.token.startsWith('hapc_v1_')).toBe(true);
        const parsedRootCred = parseAccountApiTokenCredentialV1(revealedRoot!.token);
        expect(parsedRootCred?.serverIdentityId).toBe(serverIdentityId);
        expect(parsedRootCred?.accountId).toBe('account-owner');

        expect(revealedChild!.apiToken.hasEncryptionAccess).toBe(false);
        expect(revealedChild!.apiToken.parentTokenId).toBe(revealedRoot!.apiToken.tokenId);
        expect(revealedChild!.token.startsWith('hap_v1_')).toBe(true);

        expect(activeTokens.has(rootTokenId)).toBe(false);
        expect(activeTokens.has(childTokenId)).toBe(false);
        expect(activeTokens.has(revealedRoot!.apiToken.tokenId)).toBe(true);
        expect(activeTokens.has(revealedChild!.apiToken.tokenId)).toBe(true);
        expect(JSON.stringify(result)).not.toContain(revealedRoot!.token);
        expect(JSON.stringify(result)).not.toContain(revealedChild!.token);
    });

    it('presentApiTokenRevealModal settles true only after user dismissal and false when host is unavailable or unmounts early', async () => {
        const apiToken = {
            tokenId: 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d',
            label: 'CI deploy',
            displayPrefix: 'hap_v1_dd03e74b',
            createdAt: '2026-08-22T12:00:00.000Z',
            lastUsedAt: null,
            expiresAt: null,
            hasEncryptionAccess: false,
            hasUnattendedTeamAccess: true,
            grant: API_TOKEN_FULL_GRANT_V1,
            parentTokenId: null,
            activeChildCount: 0,
            embedConfig: null,
        } as const;
        const bearer = `hap_v1_${apiToken.tokenId}_${'c'.repeat(43)}`;

        // No modal host -> false
        await expect(presentApiTokenRevealModal({
            token: bearer,
            apiToken,
            modal: { show: () => '', confirm: async () => true, hide: () => {} },
        })).resolves.toBe(false);

        // Host unmounts without user dismissal -> false
        await expect(presentApiTokenRevealModal({
            token: bearer,
            apiToken,
            modal: {
                show: (config) => {
                    queueMicrotask(() => config.onHostUnmount?.());
                    return 'modal-unmount';
                },
                confirm: async () => true,
                hide: () => {},
            },
        })).resolves.toBe(false);

        // User copies and dismisses -> true
        await expect(presentApiTokenRevealModal({
            token: bearer,
            apiToken,
            modal: {
                show: (config) => {
                    const props: unknown = config.props;
                    if (typeof props !== 'object' || props === null || !('controller' in props)) {
                        throw new Error('Expected a token reveal modal');
                    }
                    const { controller } = props;
                    if (typeof controller !== 'object' || controller === null ||
                        !('getState' in controller) || typeof controller.getState !== 'function' ||
                        !('acknowledgeReveal' in controller) || typeof controller.acknowledgeReveal !== 'function') {
                        throw new Error('Expected a token reveal controller');
                    }
                    const state: unknown = controller.getState();
                    expect(state).toMatchObject({ reveal: { token: bearer } });
                    controller.acknowledgeReveal();
                    void Promise.resolve(config.onDismissRequest?.('action')).then((allowed) => {
                        if (allowed) config.onHostUnmount?.();
                    });
                    return 'modal-ok';
                },
                confirm: async () => false,
                hide: () => {},
            },
        })).resolves.toBe(true);
    });
});
