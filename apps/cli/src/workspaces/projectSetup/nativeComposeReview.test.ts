import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DeploymentApprovalReviewV1Schema } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentSecretVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { projectOwnServerDeploymentReview } from '@/deployments/targets/ownServer/ownServerDeploymentReview';

import { nativeComposeSourceVariables } from './nativeComposeInterpolation';
import { projectNativeComposeReview } from './nativeComposeReview';

const composeOutput = JSON.parse(readFileSync(new URL('./nativeComposeVariables.fixture.json', import.meta.url), 'utf8')) as
    Readonly<Record<'authored' | 'envFile', Readonly<{ output: Readonly<Record<string, unknown>> }>>>;

/** The deploy approval page reads this projection through the Protocol reader; the two must not drift. */
describe('native Compose review projection', () => {
    it('is the exact shape the deployment approval reader accepts, with redacted values and risks kept', () => {
        const review = projectNativeComposeReview({ services: {
            web: { restart: 'unless-stopped', healthcheck: { test: ['CMD', 'true'] },
                ports: [{ target: 3000, published: '3000', host_ip: '0.0.0.0', protocol: 'tcp' }] },
            worker: { scale: 2, restart: 'no', volumes: [{ type: 'bind', source: '/var/run/docker.sock', target: '/var/run/docker.sock' }] },
        } }, '/srv/release', value => value.replaceAll('hunter2', '***'));

        const parsed = DeploymentApprovalReviewV1Schema.parse({
            ...review,
            target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' },
            runtimeMachines: [{ machineId: 'machine-a', review: { ...review,
                target: { engine: 'dockerDesktop', requiresAwakeComputerAndDockerDesktop: true, domains: 'unavailableDockerDesktop' } } }],
        });

        expect(parsed).toMatchObject({ inspection: 'complete', services: [{ name: 'web' }, { name: 'worker', replicas: 2 }] });
        expect(parsed).toMatchObject({ risks: expect.arrayContaining([{ kind: 'docker_socket', service: 'worker' },
            { kind: 'non_loopback_publish', service: 'web' }]) });
    });

    it('projects stored revisions and phase-bound secret names without disclosing documents, values or references', () => {
        const environment = createDeploymentEnvironmentDetailV1();
        environment.content.ownServer = { rollout: 'recreate', autoRestorePreviousRelease: true };
        environment.content.retainPreviousDeployments = 3;
        environment.content.ingress = { kind: 'edgeCaddy', edgeMachineId: 'edge-machine' };
        environment.content.bindings = [
            createDeploymentSecretVariableBindingV1({ name: 'RUNTIME_SECRET', phase: 'runtime', resourceId: 'runtime', resourceRevision: 1 }),
            createDeploymentSecretVariableBindingV1({ name: 'BUILD_SECRET', phase: 'build', resourceId: 'build', resourceRevision: 1 }),
            { purpose: 'variable', name: 'PLAIN_SETTING', phase: 'runtime', source: { kind: 'value', value: 'private-nonsecret-sentinel' } },
        ];
        const receipt = createDeploymentReceiptDetailV1();
        const sourceIntent = { kind: 'stored' as const, contentRevision: 7, composeDigest: `sha256:${'c'.repeat(64)}` as const,
            document: 'private-stored-document-sentinel', profiles: [], services: ['web'] };
        const input = { machineId: 'machine-a', environment, servingReceipt: receipt,
            inputBasis: { v: 1 as const, environmentId: environment.environment.id, environmentRevision: 1,
                targetLinkId: 'target-link', targetLinkRevision: 1, sourceIntent, manifestFingerprint: 'manifest',
                configInputDigests: [], physicalProjectName: 'review', toolVersion: '2.39.4', services: ['web'], profiles: [],
                members: [{ machineId: 'machine-a', installationId: 'installation-a' }], bindings: environment.content.bindings, images: [] },
            nativeReview: projectNativeComposeReview({ services: { web: {} } }, '/srv/release', value => value),
            target: { engine: 'native' as const, requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' as const } };
        const review = projectOwnServerDeploymentReview(input);
        expect.soft(review, 'the real recreate owner stops the serving generation before starting its replacement')
            .toMatchObject({ downtime: 'stopThenStart' });
        expect.soft(review, 'retention is the configured policy, never a fabricated kept count or disk measurement')
            .toMatchObject({ rollbackStorage: { keepPreviousDeployments: 3 } });
        expect(DeploymentApprovalReviewV1Schema.parse(review)).toEqual(review);
        expect(review).toMatchObject({ environment: { name: environment.content.name, ingress: environment.content.ingress },
            revision: { kind: 'stored', contentRevision: 7, composeDigest: sourceIntent.composeDigest },
            replaces: { deploymentId: receipt.deployment.id, revision: { kind: 'repository' } }, secretBindingNames: ['RUNTIME_SECRET'] });
        expect(projectOwnServerDeploymentReview({ ...input, onFailure: 'keepPartial' })).toMatchObject({ onFailure: 'keepPartial' });
        expect(JSON.stringify(review)).not.toMatch(/private-stored-document-sentinel|private-nonsecret-sentinel|shared-resource|PLAIN_SETTING/);
        const firstBuild = projectOwnServerDeploymentReview({ ...input, servingReceipt: null,
            inputBasis: { ...input.inputBasis, buildServices: ['web'] } });
        expect(firstBuild.replaces).toBeNull();
        expect(firstBuild).not.toHaveProperty('downtime');
        expect(firstBuild.secretBindingNames).toEqual(['RUNTIME_SECRET', 'BUILD_SECRET']);
        environment.content.retainPreviousDeployments = 0;
        environment.content.ownServer.rollout = 'startFirst';
        const notYetProduced = projectOwnServerDeploymentReview(input);
        expect(notYetProduced).not.toHaveProperty('downtime');
        expect(notYetProduced).toMatchObject({ rollbackStorage: { keepPreviousDeployments: 0 } });
        for (const row of [review, firstBuild, notYetProduced]) {
            expect(row).not.toHaveProperty('domains');
            expect(row).not.toHaveProperty('tls');
            expect(row).not.toHaveProperty('rollbackStorage.keptBytes');
            expect(row).not.toHaveProperty('rollbackStorage.freeBytes');
        }
    });
});


describe('variables a Compose app uses, from what the real Compose CLI printed (nativeComposeVariables.fixture.json)', () => {
    const review = (kind: 'authored' | 'envFile', names: readonly string[]) => {
        const environment = createDeploymentEnvironmentDetailV1();
        const bindings = names.map(name => ({ purpose: 'variable' as const, name, phase: 'runtime' as const,
            source: { kind: 'value' as const, value: 'private-value-sentinel' }, ...(name.startsWith('OTEL_') ? { managedBy: 'telemetry' as const } : {}) }));
        const nativeReview = projectNativeComposeReview({ services: { web: {} } }, '/release', value => value,
            nativeComposeSourceVariables(composeOutput[kind].output));
        return projectOwnServerDeploymentReview({ machineId: 'machine-a', environment, servingReceipt: null,
            inputBasis: { v: 1, environmentId: environment.environment.id, environmentRevision: 1, targetLinkId: 'target', targetLinkRevision: 1,
                sourceIntent: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}`, document: 'private-document-sentinel', profiles: [], services: ['web'] },
                manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'review', toolVersion: '2.40.3',
                services: ['web'], profiles: [], members: [{ machineId: 'machine-a', installationId: 'install-a' }], bindings, images: [] },
            nativeReview, target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' } });
    };

    it('reports only a variable nothing reads, and only a name left without a value', () => {
        // Read as ${USED}; passed on bare in a list and a map; set by the file itself, which the bound value replaces;
        // a secret's and a config's source; bare build arguments in both forms; and one Happier manages.
        const used = ['USED', 'PASSED', 'MAPPED', 'LOG_LEVEL', 'SECRET_NAME', 'CONFIG_NAME', 'BARE_ARG', 'MAP_ARG', 'OTEL_SERVICE_NAME'];
        const reviewed = review('authored', [...used, 'UNUSED']);
        expect(reviewed.variableUseWarnings).toEqual([{ kind: 'unusedBinding', name: 'UNUSED' },
            { kind: 'unboundVariable', name: 'MIXED' }, { kind: 'unboundVariable', name: 'UNBOUND' }]);
        expect(DeploymentApprovalReviewV1Schema.parse(reviewed)).toEqual(reviewed);
        expect(JSON.stringify(reviewed)).not.toMatch(/private-|ESCAPED|EXTENSION_ONLY|DEFAULTED|DASHED|composeVariables/);
        // Nothing bound: what takes its value from outside has none. A bare build argument may have a default in its Dockerfile.
        expect(review('authored', []).variableUseWarnings?.map(({ name }) => name))
            .toEqual(['CONFIG_NAME', 'MAPPED', 'MIXED', 'PASSED', 'SECRET_NAME', 'UNBOUND', 'USED']);
    });

    it('calls nothing unused when an env file may read it, since no model shows what that file refers to', () => {
        expect(review('envFile', ['INSIDE_FILE', 'UNUSED']).variableUseWarnings).toEqual([{ kind: 'unboundVariable', name: 'UNBOUND' }]);
    });
});
