import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import nacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { DATABASE_DESCRIBE_ACTION_ID_V1, DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_TARGETS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { createPluginPagePlacementFixture } from '@/dev/testkit/fixtures/pluginPageProjectionFixture';
import { buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { machinePluginStructuredMessageActionExecute } = await import('@/sync/ops/machineContributionRegistryProjection');
const { executeOriginalAccountMachineAction } = await import('./externalActionAccountTransport');

describe('UI executeOriginalAccountMachineAction Link-only Guest deployment read carrier', () => {
    const serverIdentityId = 'srv_ui_link_guest';
    const guestAccountId = 'guest-ui';
    const ownerAccountId = 'owner-ui';
    const hostMachineId = 'controller-ui-1';
    const installationId = 'inst-ui-controller-1';
    let serverId: string;
    let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | null = null;

    beforeEach(async () => {
        await homes.reset();
        serverId = await homes.addHome({
            name: 'UI Link Guest Home',
            serverUrl: 'https://ui-link-guest.test',
            serverIdentityId,
            accountId: guestAccountId,
            accountEncryptionMode: 'plain',
            currentAccount: true,
            active: false,
        });
        account = await captureLazyActionAccountContext(serverId);
    });

    afterEach(async () => {
        account?.dispose();
        account = null;
        await homes.reset();
    });

    function makeDatabaseStatementInput() {
        const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
        return {
            action,
            input: {
                target: {
                    kind: 'managed_deployment' as const,
                    environment: { serverId: serverIdentityId, projectSourceId: 'source-1', environmentId: 'env-1' },
                    targetLinkId: 'link-data-1',
                    contribution: { pluginId: 'happier.neon', contributionId: 'database' },
                    platformProjectId: 'proj-1',
                    branchId: 'main',
                    database: 'neondb',
                },
                statement: 'SELECT 1',
                mode: 'read' as const,
            },
        };
    }

    it.each([
        ['signed console statement', DATABASE_STATEMENT_RUN_ACTION_ID_V1],
        ['mounted Data list without an installation pin', DATABASE_TARGETS_LIST_ACTION_ID_V1],
    ])('%s reaches Home with Link-only access and seals the Guest requester context', async (_label, actionId) => {
        const daemonSignKey = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(9));
        const statement = makeDatabaseStatementInput();
        const mounted = actionId === DATABASE_TARGETS_LIST_ACTION_ID_V1;
        const input = mounted ? {
            action: parseQualifiedPluginActionId(actionId)!,
            input: { scope: { kind: 'environment', environment: statement.input.target.environment } },
        } : statement;
        const response = mounted ? { targets: [] } : { rows: [[1]] };
        const expectedAdmission = projectDeploymentReadAdmissionV1('action.invoke', input);
        const requestId = 'req-ui-link-guest-1';
        expect(expectedAdmission).toBeDefined();
        let mintCalls = 0;
        let relayCalls = 0;

        homes.answer(serverId, `/v1/machines/${hostMachineId}`, { status: 404, body: { error: 'machine_not_found' } });
        homes.answer(serverId, '/v1/machines', { body: { machines: [] } });
        homes.answer(serverId, '/v1/actions/action.invoke/execution-authorization', {
            select: body => {
                mintCalls += 1;
                const req = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                return {
                    status: 200,
                    body: {
                        v: 1,
                        token: 'ui-home-signed-link-carrier-token',
                        binding: {
                            serverIdentityId,
                            accountId: guestAccountId,
                            authentication: { kind: 'account', tokenEpoch: 0 },
                            actionId: 'action.invoke',
                            contributedActionId: actionId,
                            requestId,
                            target: { kind: 'machine', machineId: hostMachineId },
                            machineId: hostMachineId,
                            custodianAccountId: ownerAccountId,
                            installationId,
                            accountEncryptionMode: 'plain',
                            admittedMachineRole: 'use',
                            deploymentReadAdmission: expectedAdmission,
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(req.envelope),
                        },
                        deploymentReadCarrierInstallationPublicKey: encodeBase64(daemonSignKey.publicKey, 'base64url'),
                    },
                };
            },
        });
        homes.answer(serverId, '/v1/actions/action.invoke', {
            select: body => {
                relayCalls += 1;
                const req = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                expect(req.executionAuthorization?.deploymentReadCarrierInstallationPublicKey).toBeUndefined();
                expect(req.executionAuthorization?.requesterAccountContext).toBeDefined();
                const opened = openExternalActionRequesterAccountContextV1({
                    authorization: req.executionAuthorization!,
                    purpose: { kind: 'external_action' },
                    machineId: hostMachineId,
                    installationId,
                    serverIdentityId,
                    installationPrivateKey: daemonSignKey.secretKey,
                });
                expect(opened).not.toBeNull();
                expect(req.envelope).toMatchObject({ v: 1, input });
                return {
                    status: 200,
                    body: { v: 1, actionId: 'action.invoke', requestId, execution: { ok: true, result: response } },
                };
            },
        });

        const result = mounted
            ? await machinePluginStructuredMessageActionExecute(hostMachineId, {
                serverId, requestId, executionSurface: 'ui', qualifiedActionId: buildQualifiedPluginContributionKey(input.action),
                input: input.input,
            })
            : await executeOriginalAccountMachineAction({
                account: account!, actionId: 'action.invoke', requestId, machineId: hostMachineId, input,
            });

        expect(result).toEqual(mounted
            ? { supported: true, result: { ok: true, result: response } }
            : { ok: true, result: response });
        expect(mintCalls).toBe(1);
        expect(relayCalls).toBe(1);
    });

    it('opens the mounted Console and carries the Guest’s Run control only as far as the selected Link allows', async () => {
        await loadSyncSingletonForTests();
        const restoreActionLoader = await installRealActionExecutorModuleLoader();
        const { openEnvironmentWorkbenchPage } = await import('@happier-dev/plugins-database-workbench/navigation');
        const { createPluginPageOpenSurfaceHandler } = await import('@/components/plugins/pages/pluginPageNavigation');
        const { resolvePluginPages } = await import('@/components/plugins/pages/pluginPages');
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        const { createPluginSurfaceActionDispatchHandler } = await import('@/components/plugins/surfaces/pluginSurfaceActionDispatch');
        const { createPluginSurfaceActionControls } = await import('@/components/plugins/surfaces/pluginSurfaceActionControls');
        const daemonSignKey = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(11));
        const { action, input: { target } } = makeDatabaseStatementInput();
        const describeAction = parseQualifiedPluginActionId(DATABASE_DESCRIBE_ACTION_ID_V1)!;
        const environmentDatabaseTarget = { kind: 'deploymentEnvironment' as const, ...target.environment, controllerMachineId: hostMachineId };
        const scope = account!.accountLifetime.scope;
        const hostAction = { execute: scopedHomeActionExecutor(scope), context: { serverId, expectedAccountId: guestAccountId } };
        const bootstrap = createPluginSurfaceActionDispatchHandler({
            pluginId: DATABASE_PLUGIN_ID_V1, contributionId: 'database-environment-workbench', environmentDatabaseTarget,
            // The App carries this page itself, as its placement below says.
            callerPageOrigin: { kind: 'account' }, hostAction, actionAccountLifetime: account!.accountLifetime, isCurrent: account!.accountLifetime.isCurrent,
        });
        const controls = createPluginSurfaceActionControls({
            pluginId: DATABASE_PLUGIN_ID_V1, surfaceId: 'environment-console', environmentDatabaseTarget, hostAction,
            signal: new AbortController().signal, captureCurrentBinding: () => account!.accountLifetime.isCurrent, isPageFromOwnComputer: () => true,
            isCurrent: account!.accountLifetime.isCurrent, canManageActions: () => false,
        });
        let reads = 0;
        const descriptor = { ...createDatabaseDescriptorV1Fixture(), target, label: 'Shared database',
            placement: { serverId, accountId: ownerAccountId, machineId: hostMachineId, installationId } };
        const placement = { ...createPluginPagePlacementFixture({ pluginId: DATABASE_PLUGIN_ID_V1,
            localId: 'database-environment-workbench', title: 'Database', targetKind: 'deploymentEnvironment' }),
            hostAccountOrigin: { ...scope, custodyId: 'database-bundled', sourceCustody: { kind: 'bundled_first_party' as const,
                packagedRuntime: { kind: 'source_declaration' as const, packageName: '@happier-dev/plugins-database-workbench' } } } };
        const placements = [placement];
        const routes: string[] = [];
        const open = createPluginPageOpenSurfaceHandler({
            placements, target: environmentDatabaseTarget, accountLifetime: account!.accountLifetime,
            pages: resolvePluginPages({ placements, target: environmentDatabaseTarget }),
            navigate: route => { routes.push(route); }, stageLaunchInput: () => false,
        });
        homes.answer(serverId, `/v1/machines/${hostMachineId}`, { status: 404, body: { error: 'machine_not_found' } });
        homes.answer(serverId, '/v1/machines', { body: { machines: [] } });
        homes.answer(serverId, '/v1/actions/action.invoke/execution-authorization', {
            select: body => {
                const req = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                const admission = projectDeploymentReadAdmissionV1('action.invoke', ExternalActionRequestEnvelopeV1Schema.parse(req.envelope).input);
                expect(admission && 'databaseTarget' in admission).toBe(true);
                if (!admission || !('databaseTarget' in admission)) throw new Error('expected a database admission');
                if (admission.targetLinkId !== target.targetLinkId) {
                    return { status: 403, body: { error: 'credential_scope_denied' } };
                }
                return { body: {
                    v: 1, token: 'ui-home-signed-console-carrier',
                    binding: {
                        serverIdentityId, accountId: guestAccountId, authentication: { kind: 'account', tokenEpoch: 0 },
                        actionId: 'action.invoke', contributedActionId: admission.action.localId === describeAction.localId
                            ? DATABASE_DESCRIBE_ACTION_ID_V1 : DATABASE_STATEMENT_RUN_ACTION_ID_V1,
                        requestId: req.envelope.requestId, target: { kind: 'machine', machineId: hostMachineId },
                        machineId: hostMachineId, custodianAccountId: ownerAccountId, installationId,
                        accountEncryptionMode: 'plain', admittedMachineRole: 'use', deploymentReadAdmission: admission,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(req.envelope),
                    },
                    deploymentReadCarrierInstallationPublicKey: encodeBase64(daemonSignKey.publicKey, 'base64url'),
                } };
            },
        });
        homes.answer(serverId, '/v1/actions/action.invoke', {
            select: body => {
                const req = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                expect(openExternalActionRequesterAccountContextV1({
                    authorization: req.executionAuthorization!, purpose: { kind: 'external_action' },
                    machineId: hostMachineId, installationId, serverIdentityId, installationPrivateKey: daemonSignKey.secretKey,
                })).not.toBeNull();
                const admission = projectDeploymentReadAdmissionV1('action.invoke', ExternalActionRequestEnvelopeV1Schema.parse(req.envelope).input);
                if (!admission || !('databaseTarget' in admission)) throw new Error('expected a database admission');
                expect(admission.targetLinkId).toBe(target.targetLinkId);
                const execution = admission.access === 'write'
                    ? { ok: false, errorCode: 'database_not_an_editor', error: 'database_not_an_editor', effectAttempted: false }
                    : admission.action.localId === describeAction.localId
                        ? { ok: true, result: { ok: true, operation: 'describe', descriptor } }
                        : { ok: true, result: { rows: [[++reads]] } };
                return { body: { v: 1, actionId: 'action.invoke', requestId: req.envelope.requestId, execution } };
            },
        });
        const press = (operands: unknown) => controls.commit({
            action, prepare: value => ({ input: projectNativeJsonValueForTransport(value) }), onSettled: outcome => outcome,
        }, operands);
        try {
            await expect(openEnvironmentWorkbenchPage({
                async openSurface(view, input, options) {
                    const result = await open({ destination: qualifyPluginContributionReferenceV1(view, DATABASE_PLUGIN_ID_V1),
                        input, subPath: options?.subPath });
                    expect(result).toEqual({ ok: true });
                },
            }, descriptor, { mode: 'console' })).resolves.toMatchObject({ status: 'opened' });
            const route = new URL(routes[0]!, 'https://workbench.test');
            expect(route.searchParams.get('deploymentEnvironment')).toBe(target.environment.environmentId);
            expect(route.searchParams.get('deploymentPluginPage')).toBe('database-environment-workbench');
            expect(route.searchParams.get('deploymentPluginPath')).toMatch(/^target\/[^/]+\/console$/);
            await expect(bootstrap({
                version: 1, requestId: 'console-describe', method: 'executeAction',
                surface: { pluginId: DATABASE_PLUGIN_ID_V1, contributionId: 'database-environment-workbench',
                    surfaceId: 'environment-console', placement: 'deploymentEnvironmentSurface', platform: 'web', channel: 'internal',
                    resourceScope: [], diagnostics: [] },
                payload: { action: describeAction, input: { operation: 'describe', target } },
            })).resolves.toMatchObject({ ok: true, descriptor });
            const read = { operation: 'statement.run', mode: 'read', target, statement: { sql: 'SELECT 1', parameters: [] } };
            await expect(press(read)).resolves.toMatchObject({ ok: true, result: { rows: [[1]] } });
            await expect(press({ ...read, target: { ...target, targetLinkId: 'sibling-link' } }))
                .resolves.toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
            await expect(press({ operation: 'statement.run', mode: 'write', target, executionMode: 'transaction',
                statements: [{ sql: 'UPDATE test_rows SET active = 1', parameters: [] }] }))
                .resolves.toMatchObject({ ok: false, errorCode: 'database_not_an_editor', effectAttempted: false });
            expect(reads).toBe(1);
        } finally {
            controls.dispose();
            restoreActionLoader();
        }
    });

    it('still refuses non-Link-carrier actions with access_denied when Machine read returns 404', async () => {
        let mintCalls = 0;
        homes.answer(serverId, `/v1/machines/${hostMachineId}`, { status: 404, body: { error: 'machine_not_found' } });
        homes.answer(serverId, '/v1/machines', { body: { machines: [] } });
        homes.answer(serverId, '/v1/actions/plugins.uninstall/execution-authorization', {
            select: () => {
                mintCalls += 1;
                return { status: 500, body: { error: 'should_not_mint' } };
            },
        });

        const result = await executeOriginalAccountMachineAction({
            account: account!,
            actionId: 'plugins.uninstall',
            requestId: 'req-ui-non-carrier-1',
            machineId: hostMachineId,
            input: { pluginId: 'example.plugin' },
        });

        expect(mintCalls).toBe(0);
        expect(result).toMatchObject({ ok: false, errorCode: 'access_denied', effectAttempted: false });
    });

    it('refuses account_automation authority on a Link-only Guest read carrier', async () => {
        const daemonSignKey = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(10));
        const input = makeDatabaseStatementInput();
        const expectedAdmission = projectDeploymentReadAdmissionV1('action.invoke', input);
        const requestId = 'req-ui-automation-refused-1';

        homes.answer(serverId, `/v1/machines/${hostMachineId}`, { status: 404, body: { error: 'machine_not_found' } });
        homes.answer(serverId, '/v1/machines', { body: { machines: [] } });
        homes.answer(serverId, '/v1/actions/action.invoke/execution-authorization', {
            select: body => {
                const req = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                return {
                    status: 200,
                    body: {
                        v: 1,
                        token: 'ui-home-signed-link-carrier-token',
                        binding: {
                            serverIdentityId,
                            accountId: guestAccountId,
                            authentication: { kind: 'account', tokenEpoch: 0 },
                            actionId: 'action.invoke',
                            contributedActionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1,
                            requestId,
                            target: { kind: 'machine', machineId: hostMachineId },
                            machineId: hostMachineId,
                            custodianAccountId: ownerAccountId,
                            installationId,
                            accountEncryptionMode: 'plain',
                            admittedMachineRole: 'use',
                            deploymentReadAdmission: expectedAdmission,
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(req.envelope),
                        },
                        deploymentReadCarrierInstallationPublicKey: encodeBase64(daemonSignKey.publicKey, 'base64url'),
                    },
                };
            },
        });

        const result = await executeOriginalAccountMachineAction({
            account: account!,
            actionId: 'action.invoke',
            requestId,
            machineId: hostMachineId,
            authority: 'account_automation',
            input,
        });

        expect(result).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
    });
});
