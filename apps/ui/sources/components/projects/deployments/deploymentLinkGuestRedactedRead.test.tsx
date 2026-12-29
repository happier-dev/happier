// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { act, standardCleanup } from '@/dev/testkit';
import { renderAccountScreen as renderScreen } from '@/dev/testkit/render/renderAccountScreen';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/reactDomCjs', async () =>
    (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
const routerMock = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => routerMock.module);
vi.mock('@/modal', async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
const { Item } = await import('@/components/ui/lists/Item');
const { DeploymentEnvironmentDetail } = await import('./DeploymentEnvironmentDetail');
const { useDeploymentAccountController } = await import('./useDeploymentProject');
const { publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');

describe('Q020 Link-only Guest redacted Environment transport & detail view', () => {
    const serverIdentityId = 'srv_redacted_link_guest';
    const guestAccountId = 'guest-redacted';
    let serverId: string;

    beforeEach(async () => {
        await homes.reset();
        serverId = await homes.addHome({
            name: 'Redacted Guest Home',
            serverUrl: 'https://redacted-guest.test',
            serverIdentityId,
            accountId: guestAccountId,
            accountEncryptionMode: 'plain',
            currentAccount: true,
            active: false,
        });
    });

    afterEach(async () => {
        await standardCleanup();
        await homes.reset();
    });

    it('lists and reads a contentRedacted Environment with granted Data Link, while failing closed for non-redacted unreadable Environments', async () => {
        const redactedEnv = createDeploymentEnvironmentHeaderV1({
            id: 'env-redacted',
            serverId,
            projectSourceId: 'source-private',
            contentArtifactId: 'withheld-env-artifact',
            contentRedacted: true,
        });
        const nonRedactedEnv = createDeploymentEnvironmentHeaderV1({
            id: 'env-unreadable',
            serverId,
            projectSourceId: 'source-private',
            contentArtifactId: 'missing-env-artifact',
        });
        const dataLink = createDeploymentTargetLinkHeaderV1({
            id: 'link-data-1',
            environmentId: redactedEnv.id,
            role: 'data',
            source: { kind: 'plugin', contribution: { pluginId: 'happier.neon', localId: 'database' } },
            targetKind: 'managed',
            machines: [],
            members: [],
            contentArtifactId: 'granted-data-link-artifact',
        });

        const account = await captureLazyActionAccountContext(serverId);
        try {
            await account.createArtifactDocument({
                artifactId: dataLink.contentArtifactId,
                header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Billing Postgres' },
                body: JSON.stringify({
                    data: { engine: 'postgres' },
                }),
            });
        } finally {
            account.dispose();
        }

        homes.answer(serverId, '/v1/deployments/environments', {
            body: {
                ok: true,
                items: [redactedEnv],
                projectSources: [],
                currentDeployments: [],
                runtimeTargetLinks: [],
                servingDeployments: [],
                liveAddressDomains: [],
                coverage: 'complete',
                nextCursor: null,
            },
        });
        homes.answer(serverId, `/v1/deployments/environments/${redactedEnv.id}`, {
            body: { ok: true, environment: redactedEnv, targetLinks: [dataLink] },
        });
        homes.answer(serverId, `/v1/deployments/environments/${nonRedactedEnv.id}`, {
            body: { ok: true, environment: nonRedactedEnv, targetLinks: [] },
        });

        const grantedReceipts = [300, 200].map(requestedAtMs => createDeploymentReceiptHeaderV1({
            id: `granted-receipt-${requestedAtMs}`, environmentId: redactedEnv.id, targetLinkId: dataLink.id,
            requestedAtMs, startedAtMs: requestedAtMs + 1, settledAtMs: requestedAtMs + 2,
            contentArtifactId: `withheld-receipt-${requestedAtMs}`,
        }));
        homes.answer(serverId, `/v1/deployments/environments/${redactedEnv.id}/deployments`, {
            body: { ok: true, items: grantedReceipts, nextCursor: null },
        });

        const scope = { serverId, accountId: guestAccountId };
        const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const transport = createDeploymentReadTransport(lifetime);
        const controller = createDeploymentReadControllerV1({ scope, transport });

        try {
            // 1. listEnvironments preserves contentRedacted Environment with safe title & null projectSourceName.
            const collectionLease = controller.acquireCollection({}, { mounted: true, visible: true, focused: true });
            await collectionLease.refresh();
            const collection = collectionLease.getSnapshot();
            expect(collection.status).toBe('ready');
            expect(collection.value?.items).toHaveLength(1);
            expect(collection.value?.items[0]).toMatchObject({
                environment: { id: redactedEnv.id, contentRedacted: true },
                title: 'Shared environment',
                projectSourceName: null,
            });
            collectionLease.release();

            // 2. readEnvironment opens granted Data Link with content: null (NOT deployment_content_unavailable).
            const envLease = controller.acquireEnvironment(redactedEnv.id, { mounted: true, visible: true, focused: true });
            await envLease.refresh();
            const detailSnapshot = envLease.getSnapshot();
            expect(detailSnapshot.status).toBe('ready');
            expect(detailSnapshot.value?.content).toBeNull();
            expect(detailSnapshot.value?.targetLinks).toHaveLength(1);
            expect(detailSnapshot.value?.targetLinks[0]?.targetLink.id).toBe(dataLink.id);
            expect(detailSnapshot.value?.targetLinks[0]?.content?.data).toMatchObject({ engine: 'postgres' });
            envLease.release();

            // 3. Non-redacted Environment with unreadable content STILL fails closed with deployment_content_unavailable!
            const unreadableLease = controller.acquireEnvironment(nonRedactedEnv.id, { mounted: true, visible: true, focused: true });
            await unreadableLease.refresh();
            expect(unreadableLease.getSnapshot()).toMatchObject({
                status: 'unavailable',
                value: null,
                failure: { code: 'deployment_content_unavailable' },
            });
            unreadableLease.release();

            // 4. listDataServicePage resolves granted Data Link on contentRedacted Environment with content: null.
            const dataLease = controller.acquireDataServicePage(
                { environmentId: redactedEnv.id, database: dataLink.id },
                { mounted: true, visible: true, focused: true },
            );
            await dataLease.refresh();
            const dataSnapshot = dataLease.getSnapshot();
            expect(dataSnapshot.status).toBe('ready');
            expect(dataSnapshot.value?.items[0]?.content).toBeNull();
            expect(dataSnapshot.value?.items[0]?.selected?.address).toMatchObject({
                kind: 'managed',
                link: { targetLink: { id: dataLink.id } },
            });
            dataLease.release();

            // 5. DeploymentEnvironmentDetail renders clean read-only Link-scoped view with Data Link and zero edit/deploy/settings controls.
            const openedDatabases: string[] = [];
            const screen = await renderScreen(
                <DeploymentEnvironmentDetail
                    controller={controller}
                    environmentId={redactedEnv.id}
                    demand={{ mounted: true, visible: true, focused: true }}
                    accountId={guestAccountId}
                    serverId={serverId}
                    phone={false}
                    onOpenReceipt={() => {}}
                    onOpenDatabase={db => openedDatabases.push(db)}
                    deploy={null}
                    review={{ pendingId: null, open() {}, request() {} }}
                    lifetime={lifetime}
                />,
            );
            await vi.waitFor(() => {
                expect(screen.findByTestId('project-deployments.environment.redacted')).toBeTruthy();
            });
            expect(screen.getTextContent()).toContain('You can see the links shared with you. To see services too, ask the owner to share the project.');
            expect(screen.findByTestId(`project-deployments.environment.data.database.${dataLink.id}`)).toBeTruthy();
            expect(screen.findByTestId('project-deployments.environment.data.add')).toBeNull();
            expect(screen.findByTestId('project-deployments.environment.deploy')).toBeNull();
            await act(async () => {
                screen.pressByTestId(`project-deployments.environment.data.database.${dataLink.id}`);
            });
            expect(openedDatabases).toEqual([dataLink.id]);

            const requestOffset = homes.requests.length;
            await screen.pressByTestIdAsync('project-deployments.environment.redacted.history');
            await vi.waitFor(() => {
                const rows = screen.findAllByType(Item).filter(node => node.props.testID?.startsWith('project-deployments.receipt.row.'));
                expect(rows.map(row => row.props.testID)).toEqual(grantedReceipts.map(row => `project-deployments.receipt.row.${row.id}`));
                expect(rows.every(row => row.props.onPress === undefined && row.props.accessibilityRole !== 'button')).toBe(true);
            });
            expect(homes.requests.slice(requestOffset).some(request => request.path === '/v1/artifacts/read')).toBe(false);
        } finally {
            controller.retire();
        }
    });

    it('shows the existing refusal on the open Guest page when Home publishes a withdrawn Link grant', async () => {
        const environment = createDeploymentEnvironmentHeaderV1({
            id: 'env-revoked-link',
            serverId: serverIdentityId,
            contentArtifactId: 'private-environment-artifact',
            contentRedacted: true,
        });
        const link = createDeploymentTargetLinkHeaderV1({
            id: 'revoked-link',
            environmentId: environment.id,
            role: 'data',
            source: { kind: 'plugin', contribution: { pluginId: 'happier.neon', localId: 'database' } },
            targetKind: 'managed',
            machines: [],
            members: [],
            contentArtifactId: 'revoked-link-artifact',
        });
        let granted = true;
        const path = `/v1/deployments/environments/${environment.id}`;
        homes.answer(serverId, path, {
            select: () => granted
                ? { body: { ok: true, environment, targetLinks: [link] } }
                : { status: 403, body: { ok: false, error: 'deployment_access_denied' } },
        });
        const context = await captureLazyActionAccountContext(serverId);
        const demand = { mounted: true, visible: true, focused: true };
        function GuestPage() {
            const controller = useDeploymentAccountController(context.accountLifetime, true, demand, environment.id);
            if (!controller) return null;
            return <DeploymentEnvironmentDetail controller={controller} environmentId={environment.id} demand={demand}
                accountId={guestAccountId} serverId={serverId} phone={false} onOpenReceipt={() => {}}
                deploy={null} review={{ pendingId: null, open() {}, request() {} }} lifetime={context.accountLifetime} />;
        }

        try {
            await context.createArtifactDocument({
                artifactId: link.contentArtifactId!,
                header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Billing Postgres' },
                body: JSON.stringify({ data: { engine: 'postgres' } }),
            });
            const screen = await renderScreen(<GuestPage />);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Shared environment'));
            granted = false;
            const reads = () => homes.requests.filter(request => request.path.split('?')[0] === path).length;
            const before = reads();
            await act(async () => {
                await publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['artifact'],
                    entityIds: [link.contentArtifactId!], artifactKinds: [DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1] }, 'socket');
            });
            expect(reads()).toBe(before);
            await act(async () => {
                await publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['artifact'],
                    entityIds: [link.contentArtifactId!], artifactKinds: [DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1] }, 'socket');
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Couldn’t open this environment'));
            expect(screen.findByTestId('project-deployments.environment.redacted')).toBeNull();
            expect(reads()).toBe(before + 1);
        } finally {
            context.dispose();
        }
    });

    it.each(['discovered', 'unavailable'] as const)('presents %s database discovery on a granted own-server runtime Link with redacted content', async discovery => {
        const { DeploymentEnvironmentDetail } = await import('./DeploymentEnvironmentDetail');
        const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
        const runtimeLink = {
            ...createDeploymentEnvironmentDetailV1().targetLinks[0]!.targetLink,
            id: 'link-own-server-runtime',
            environmentId: 'env-redacted-runtime',
            role: 'runtime' as const,
            targetKind: 'ownServer' as const,
            activeDeploymentId: 'dep-serving-1',
        };
        const redactedEnv = {
            ...createDeploymentEnvironmentDetailV1().environment,
            serverId,
            id: 'env-redacted-runtime',
            contentRedacted: true as const,
            runtimeTargetLinkId: runtimeLink.id,
            controllerMachineId: 'machine-owner-host',
        };
        const grantedDescriptor = {
            target: {
                kind: 'deployment_service' as const,
                environment: { serverId: redactedEnv.serverId, projectSourceId: redactedEnv.projectSourceId, environmentId: redactedEnv.id },
                deploymentId: 'dep-serving-1',
                targetLinkId: runtimeLink.id,
                serviceId: 'database',
                database: 'app',
            },
            label: 'Database',
            engine: 'postgresql' as const,
            origin: { label: 'Database' },
            placement: { serverId: redactedEnv.serverId, accountId: guestAccountId, machineId: 'machine-owner-host', installationId: 'inst-1' },
            capabilities: [],
        };
        const siblingDescriptor = {
            ...grantedDescriptor,
            target: { ...grantedDescriptor.target, targetLinkId: 'link-other-ungranted', serviceId: 'secret-db' },
        };
        const detail = {
            environment: redactedEnv,
            content: null,
            runtimeTargetLink: runtimeLink,
            targetLinks: [{ targetLink: runtimeLink }],
        };
        const controller = createDeploymentReadControllerV1({
            scope: { serverId, accountId: guestAccountId, projectSourceId: redactedEnv.projectSourceId },
            transport: {
                listEnvironments: async () => ({ ok: true as const, value: { items: [], nextCursor: null } }),
                readEnvironment: async () => ({ ok: true as const, value: detail }),
                listHistory: async () => ({ ok: true as const, value: { ok: true as const, items: [], nextCursor: null } }),
                readReceipt: async () => ({ ok: false as const, failure: { code: 'not_found', retryable: false } }),
                listDataServicePage: async (_scope, query) => ({
                    ok: true as const,
                    value: {
                        items: [{
                            environment: redactedEnv,
                            title: 'Shared environment',
                            content: null,
                            ...(discovery === 'discovered' ? { databaseTargets: [grantedDescriptor, siblingDescriptor] } : {
                                databaseSubjectFailure: { code: 'plugin_activation_failed', retryable: false },
                            }),
                            ...(query.database === 'database' ? {
                                selected: { detail, address: { kind: 'selfHosted' as const, data: { service: 'database', engine: 'postgres' as const } } },
                                workbenchTarget: { ok: true as const, value: grantedDescriptor },
                            } : {}),
                        }],
                        nextCursor: null,
                    },
                }),
            },
        });
        try {
            const openedDatabases: string[] = [];
            const screen = await renderScreen(
                <DeploymentEnvironmentDetail
                    controller={controller}
                    environmentId={redactedEnv.id}
                    demand={{ mounted: true, visible: true, focused: true }}
                    accountId={guestAccountId}
                    serverId={serverId}
                    phone={false}
                    onOpenReceipt={() => {}}
                    onOpenDatabase={db => openedDatabases.push(db)}
                    deploy={null}
                    review={{ pendingId: null, open() {}, request() {} }}
                    lifetime={null}
                />,
            );
            await vi.waitFor(() => {
                expect(screen.findByTestId('project-deployments.environment.redacted')).toBeTruthy();
                if (discovery === 'discovered') {
                    expect(screen.findByTestId('project-deployments.environment.data.database.database')).toBeTruthy();
                } else {
                    expect(screen.getTextContent()).toContain('Database details aren’t available in this shared environment.');
                }
            });
            expect(screen.findByTestId('project-deployments.environment.data.empty')).toBeNull();
            expect(screen.findByTestId('project-deployments.environment.data.database.secret-db')).toBeNull();
            expect(screen.findByTestId('project-deployments.environment.data.add')).toBeNull();
            expect(screen.findByTestId('project-deployments.environment.deploy')).toBeNull();
            if (discovery === 'discovered') {
                await act(async () => {
                    screen.pressByTestId('project-deployments.environment.data.database.database');
                });
                expect(openedDatabases).toEqual(['database']);
            } else {
                expect(screen.getTextContent()).not.toContain('plugin_activation_failed');
                expect(screen.getTextContent()).not.toContain('Couldn’t open this environment');
            }
        } finally {
            controller.retire();
        }
    });
});
