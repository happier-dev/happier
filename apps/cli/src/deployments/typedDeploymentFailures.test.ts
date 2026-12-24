import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { expect, it } from 'vitest';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { admitStoredComposeDefinition, assertStoredComposeToolSupport, normalizeStoredComposeDefinitionInput, storedComposeDefinitionDigest } from '@/workspaces/projectSetup/nativeComposeSource';
import { prepareServiceAdoptionForHost } from './serviceAdoptionForHost';
import { createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { assertReviewedDeploymentSource } from './reviewedSource';
import { resolveOwnServerDeploymentEnvironmentInstanceIdForHost } from './targets/ownServer/paths';
import { privateServiceForwardAcquisitionError, projectDeploymentException, projectDeploymentFailure, projectDeploymentReceiptFailure, rethrowDeploymentSourceAcquisitionFailure } from './deploymentFailure';
import { projectDeploymentReceiptInvestigationV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { CaddyDomainMaterializationError } from './targets/ownServer/caddyRouteMaterialization';
import { observeOwnServerTeardownVolumes } from './targets/ownServer/teardownVolumes';
import { createHappierJsonExecutorFromTextRunner } from '@happier-dev/cli-common/systemTasks';

it('exposes the deepest typed native cause through exact receipt investigation', () => {
    const failureCause = { phase: 'filesystem.listener', errorClass: 'TypeError', errorCode: 'EADDRNOTAVAIL', httpStatus: null };
    const failed = projectDeploymentFailure('filesystem_transfer_failed', {
        ok: false, errorCode: 'filesystem_transfer_failed', error: 'private native message', failureCause,
    });
    const investigation = projectDeploymentReceiptInvestigationV1({
        failure: projectDeploymentReceiptFailure(failed, 'activate'),
    });
    expect(investigation.failure).toMatchObject({ code: 'filesystem_transfer_failed', phase: 'activate', failureCause });
    expect(JSON.stringify(investigation)).not.toContain('private native message');
});

it('names the failed guest CLI step and its output in the deploy cause, without its secrets', async () => {
    // F14 E2EE: App enrollment's guest `happier … --json` exited non-zero and the deploy said only cli_command_failed.
    const executor = createHappierJsonExecutorFromTextRunner(async () => ({ status: 3, stdout: '',
        stderr: 'x Daemon exited: Authorization: Bearer secret-guest-token' }));
    const failure = await executor.runHappierJson(['--server', 'home', 'daemon', 'status', '--json']).then(() => null, error => error);
    const projected = projectDeploymentException(failure, { phase: 'deployment.failure' });
    expect(projected).toMatchObject({ errorCode: 'cli_command_failed', details: { kind: 'managedNative', nativeCause: {
        localCause: 'native_command_failed', command: 'run', exitCode: 3,
        failureCause: { phase: 'guest_cli.daemon.status', errorCode: 'cli_command_failed' },
        stderr: expect.stringContaining('Daemon exited') } } });
    expect(JSON.stringify(projected)).not.toContain('secret-guest-token');
});

it('retains source review refusals in the Action result', () => {
    const content = createDeploymentReceiptDetailV1().content;
    let caught: unknown;
    try { assertReviewedDeploymentSource({ intent: { serverId: 'home', environmentId: 'env', targetLinkId: 'link', services: ['db'] }, content }); }
    catch (error) { caught = error; }
    expect(normalizeActionExecutorThrownError(caught)).toMatchObject({ errorCode: 'target_mismatch', error: 'target_mismatch' });
});

it('retains native deployment identity validation in the Action result', () => {
    let caught: unknown;
    try { resolveOwnServerDeploymentEnvironmentInstanceIdForHost('home', '../other'); }
    catch (error) { caught = error; }
    expect(normalizeActionExecutorThrownError(caught)).toMatchObject({ errorCode: 'invalid_request', error: 'Invalid deployment identity' });
});

it('retains service forward acquisition failures and their cause', () => {
    const native = Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
    const error = privateServiceForwardAcquisitionError(native);
    const failure = projectDeploymentException(error);
    const receipt = projectDeploymentReceiptInvestigationV1({
        failure: projectDeploymentReceiptFailure(failure, 'activate'),
    }).failure;
    expect(receipt).toMatchObject({ code: 'private_service_destination_unreachable',
        failureCause: { phase: 'deployment.reference.acquire', errorCode: 'ECONNREFUSED' } });
    expect(readDeploymentRefusalRecoveryV1(failure.errorCode, receipt)).toMatchObject({
        nextAction: { destination: 'machines' },
    });
    expect(JSON.stringify(receipt)).not.toContain('connection refused');
});

it.each(['git_selection_unavailable', 'blob_unavailable', 'not_found', 'REMOTE_NETWORK_FAILED', 'REMOTE_AUTH_REQUIRED', 'COMMAND_TIMEOUT'])('retains source acquisition translation and its cause for %s', code => {
    let caught: unknown;
    try { rethrowDeploymentSourceAcquisitionFailure(Object.assign(new Error('selection unavailable'), { code })); }
    catch (error) { caught = error; }
    const failure = projectDeploymentException(caught);
    const receipt = projectDeploymentReceiptInvestigationV1({
        failure: projectDeploymentReceiptFailure(failure, 'activate'),
    }).failure;
    expect(receipt).toMatchObject({ code: 'deployment_source_unavailable',
        failureCause: { phase: 'deployment.source.acquire', errorCode: code } });
    const recovery = readDeploymentRefusalRecoveryV1(failure.errorCode, receipt);
    expect(recovery).toMatchObject({ nextAction: { destination: 'source' } });
    // A missing branch and a Git host that can't be read are different things to put right.
    if (code === 'not_found') expect(recovery?.remedy).toMatch(/selected branch/);
    if (/^(?:REMOTE|COMMAND)_/u.test(code)) expect(recovery?.remedy).toMatch(/Git host/);
    expect(JSON.stringify(receipt)).not.toContain('selection unavailable');
});

it('retains Domain materialization validation in the Action result', () => {
    expect(normalizeActionExecutorThrownError(new CaddyDomainMaterializationError())).toMatchObject({
        errorCode: 'invalid_parameters', error: 'Unsupported canonical redirect destination' });
});

it('retains teardown inventory refusal in the Action result', async () => {
    // Native Docker execution is the process boundary.
    let caught: unknown;
    try { await observeOwnServerTeardownVolumes({ resources: [{ id: 'volume', kind: 'data', ownership: 'owned', disposition: 'remove' }],
        run: async () => ({ exitCode: 1, stdout: '', stderr: '' }) }); } catch (error) { caught = error; }
    expect(normalizeActionExecutorThrownError(caught)).toMatchObject({ errorCode: 'volume_observation_unavailable' });
});


it('explains the exact image rejected before review and points at the Compose source', () => {
    const refusal = projectDeploymentException(new PluginError({ code: 'native_failed', details: {
        kind: 'deploymentImageResolutionFailure', service: 'web',
        reference: 'example.invalid/field-notes:latest', reason: 'deployment_image_not_found',
    } }));
    expect(readDeploymentRefusalRecoveryV1(refusal.errorCode, refusal.details)).toMatchObject({
        remedy: expect.stringContaining('The registry could not find image example.invalid/field-notes:latest for service web.'),
        nextAction: { destination: 'source' },
    });
});

it('preserves stored Compose source refusals and Move remedy through Action normalization instead of action_failed (c250)', async () => {
    const needsRepoError = await normalizeStoredComposeDefinitionInput({
        from: 'compose',
        document: JSON.stringify({ services: { web: { image: 'app:1', build: '.' } } }),
        profiles: [],
        services: ['web'],
    }).then(() => null, error => error);
    expect(normalizeActionExecutorThrownError(needsRepoError)).toMatchObject({
        errorCode: 'needs_repository',
        error: 'Move to a repository, then Prepare if needed',
    });

    const staleDoc = JSON.stringify({ services: { web: { image: 'app:1' } } });
    const staleError = await admitStoredComposeDefinition({
        kind: 'stored',
        contentRevision: 1,
        document: staleDoc,
        composeDigest: `sha256:${'0'.repeat(64)}`,
        profiles: [],
        services: ['web'],
    }).then(() => null, error => error);
    expect(normalizeActionExecutorThrownError(staleError)).toMatchObject({
        errorCode: 'approval_stale',
        error: 'Stored Compose source changed',
    });

    const invalidServicesDoc = JSON.stringify({ version: '3' });
    const invalidError = await admitStoredComposeDefinition({
        kind: 'stored',
        contentRevision: 1,
        document: invalidServicesDoc,
        composeDigest: storedComposeDefinitionDigest({ document: invalidServicesDoc }),
        profiles: [],
        services: [],
    }).then(() => null, error => error);
    expect(normalizeActionExecutorThrownError(invalidError)).toMatchObject({
        errorCode: 'invalid_request',
        error: 'Compose services are required',
    });

    const unsupportedError = await assertStoredComposeToolSupport(
        JSON.stringify({ services: { web: { image: 'app:1' } }, configs: { cfg: { content: 'a=1' } } }),
        '2.20.0',
    ).then(() => null, error => error);
    expect(normalizeActionExecutorThrownError(unsupportedError)).toMatchObject({
        errorCode: 'unsupported',
        error: 'Update Docker Compose to use inline configs',
        details: { reason: 'compose_inline_config_unsupported', requiredVersion: '2.23.1' },
    });
});

it('preserves needs_repository and recovery through prepareServiceAdoptionForHost instead of action_failed (c250)', async () => {
    const retirement = new AbortController();
    const result = await prepareServiceAdoptionForHost({
        actionId: 'machines.services.adopt',
        input: {
            serverId: 'home',
            machineId: 'machine-a',
            serviceId: 'svc-1',
            expectedGeneration: 'gen-1',
            requestKey: 'req-1',
            mode: 'review',
            profiles: [],
        },
        context: { serverId: 'home', signal: new AbortController().signal },
    }, {
        serverId: 'home',
        machineId: 'machine-a',
        acquirePluginRuntimeRegistryLease: async () => ({
            registry: {
                projectManagedServices: {
                    listMachineServices: () => [{
                        serviceId: 'svc-1',
                        serverId: 'home',
                        machineId: 'machine-a',
                        instanceId: 'gen-1',
                        watch: { adapter: { pluginId: 'happier.machine.services', localId: 'compose' } },
                        isCurrent: () => true,
                        retirementSignal: retirement.signal,
                    }],
                },
                resolveProjectNativeAdapter: async () => ({
                    kind: 'ready',
                    lease: {
                        captureNativeServiceLifecycle: () => ({
                            kind: 'ready',
                            captureComposeDefinition: async () => {
                                await normalizeStoredComposeDefinitionInput({
                                    from: 'compose',
                                    document: JSON.stringify({ services: { web: { image: 'app:1', build: '.' } } }),
                                    profiles: [],
                                    services: ['web'],
                                });
                                throw new Error('unreachable');
                            },
                            release: async () => {},
                        }),
                    },
                }),
            },
            release: async () => {},
        }) as unknown as Awaited<ReturnType<NonNullable<Parameters<typeof prepareServiceAdoptionForHost>[1]['acquirePluginRuntimeRegistryLease']>>>,
        readInstallation: async () => 'installation-a',
        prepareCreate: async () => ({ ok: false, errorCode: 'unexpected', error: 'unexpected' }),
        readEnvironment: async () => { throw new Error('unexpected'); },
    });

    expect(result).toMatchObject({ ok: false, errorCode: 'needs_repository' });
    expect(result).not.toMatchObject({ errorCode: 'action_failed' });
    if ('ok' in result && !result.ok) {
        expect(readDeploymentRefusalRecoveryV1(result.errorCode, result.details)).toMatchObject({
            nextAction: { destination: 'source' },
        });
    }
});
