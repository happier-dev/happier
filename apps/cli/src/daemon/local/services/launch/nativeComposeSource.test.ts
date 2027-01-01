import { expect, it } from 'vitest';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { withNativeComposeBuildFixture } from './nativeComposeBuild.testkit';
import { readNativeComposeSourceBytes } from './nativeComposeSource';
import { projectDeploymentException, projectDeploymentFailure, projectDeploymentReceiptFailure } from '@/deployments/deploymentFailure';
import { readDeploymentChildResult } from '@/deployments/deploymentChild';
import { readDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { projectExternalActionExecutionResultV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { normalizeActionExecuteResult, projectCliActionFailure } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { formatHappierMcpToolFailure } from '@/mcp/server/registerHappierMcpBuiltInTools';

it('names the missing selected Compose file through native preparation and child transport with Source recovery', async () => {
    await withNativeComposeBuildFixture(async ({ project, source, requests }) => {
        // The immutable source and filesystem reader are real; only Docker is a process boundary fixture.
        await rm(join(source.rootPath, 'compose.yaml'));
        const error: unknown = await project.prepareImages({ planOnly: true }).catch((failure: unknown) => failure);
        expect(error).toMatchObject({ code: 'deployment_source_unavailable',
            details: { kind: 'deploymentSourceFileUnavailable', path: 'compose.yaml', reason: 'absent' } });
        const failure = projectDeploymentFailure('deployment_source_unavailable', error);
        expect(failure).toMatchObject({ errorCode: 'deployment_source_unavailable',
            details: { requiredFact: 'deploymentActionResult' },
            failureCause: { phase: 'deployment.source.compose_file.absent' } });
        expect(failure.error).toBe('deployment_source_unavailable');
        const wireFailure: unknown = JSON.parse(JSON.stringify(failure));
        expect(readDeploymentChildResult(wireFailure)).toEqual(wireFailure);
        expect(readDeploymentFailureRecoveryV1(failure.errorCode, failure).nextAction.destination).toBe('source');
        expect(requests.some(request => request.args.includes('bake') || request.args.includes('up'))).toBe(false);
    });
});

it('uses the first implicit Compose filename from the deployed repository root', async () => {
    await withNativeComposeBuildFixture(async ({ project, requests }) => {
        await project.prepareImages({ planOnly: true });
        expect(requests.some(({ args }) => args.some(arg => arg.endsWith('/docker-compose.yml') || arg.endsWith('\\docker-compose.yml')))).toBe(true);
        expect(requests.some(({ args }) => args.some(arg => arg.endsWith('/compose.yaml') || arg.endsWith('\\compose.yaml')))).toBe(false);
    }, { sourceKind: 'repository', sourceComposePath: 'docker-compose.yml' });
});

it('keeps typed absence when a deployed repository has no supported Compose filename', async () => {
    await withNativeComposeBuildFixture(async ({ project, source }) => {
        await rm(join(source.rootPath, 'compose.yaml'));
        const error: unknown = await project.prepareImages({ planOnly: true }).catch((failure: unknown) => failure);
        expect(error).toMatchObject({ code: 'deployment_source_unavailable',
            details: { kind: 'deploymentSourceFileUnavailable', path: 'compose.yaml', reason: 'absent' } });
    }, { sourceKind: 'repository' });
});

it('keeps that a missing Compose file was a folder’s, so its recovery never asks for a branch or revision', async () => {
    await withNativeComposeBuildFixture(async ({ source }) => {
        const error: unknown = await readNativeComposeSourceBytes(source.rootPath, 'absent.yaml', 'folder').catch((failure: unknown) => failure);
        const failure = projectDeploymentFailure('deployment_source_unavailable', error);
        expect(failure).toMatchObject({ failureCause: { phase: 'deployment.source.folder_compose_file.absent' } });
        // A receipt keeps the cause and not the details; both say the same.
        for (const kept of [failure, { failureCause: failure.failureCause }]) {
            const { remedy } = readDeploymentFailureRecoveryV1(failure.errorCode, kept);
            expect(remedy).toMatch(/folder/i);
            expect(remedy).not.toMatch(/revision|branch/i);
        }
    });
});

it.each([
    ['manifest unknown', 'deployment_image_not_found', 'could not find'],
    ['registry.example.test/web:mutable: not found', 'deployment_image_not_found', 'could not find'],
    ['unauthorized: authentication required', 'deployment_image_pull_denied', 'may need a sign-in or may not exist'],
    // ghcr.io for a private or missing image, and a registry that asks for a user name.
    ['ERROR: failed to authorize: failed to fetch anonymous token: unexpected status from GET request to https://ghcr.io/token?scope=repository%3Aacme%2Fweb%3Apull&service=ghcr.io: 403 Forbidden', 'deployment_image_pull_denied', 'may need a sign-in or may not exist'],
    ['ERROR: failed to authorize: failed to fetch anonymous token: denied', 'deployment_image_pull_denied', 'may need a sign-in or may not exist'],
    ['ERROR: unexpected status from HEAD request to https://registry.example.test/v2/web/manifests/mutable: 401 Unauthorized', 'deployment_image_pull_denied', 'may need a sign-in or may not exist'],
    ['connection timed out', 'native_compose_command_failed', 'could not resolve'],
] as const)('preserves a review image lookup failure (%s) for CLI and agent Actions', async (stderr, reason, explanation) => {
    await withNativeComposeBuildFixture(async ({ project, requests }) => {
        const error: unknown = await project.prepareImages({ planOnly: true }).catch((failure: unknown) => failure);
        const failure = projectDeploymentException(error);
        const details = { kind: 'deploymentImageResolutionFailure', service: 'web',
            reference: 'registry.example.test/web:mutable', reason };
        expect(requests.some(request => request.args.slice(0, 3).join(' ') === 'buildx imagetools inspect'
            && request.args.at(-1) === details.reference)).toBe(true);
        expect(failure).toMatchObject({ errorCode: 'native_failed', details, failureCause: { errorCode: reason } });
        expect(failure.error).toContain(details.reference);
        expect(failure.error).toContain(explanation);
        const wireFailure: unknown = JSON.parse(JSON.stringify(failure));
        expect(readDeploymentChildResult(wireFailure)).toEqual(wireFailure);
        const external = projectExternalActionExecutionResultV1(failure);
        expect(external).toEqual(wireFailure);
        if (!external) throw new Error('Expected a transportable Action failure');
        const cli = normalizeActionExecuteResult(external);
        expect(cli).toMatchObject({
            ok: false, errorCode: failure.errorCode, errorMessage: failure.error, details, failureCause: failure.failureCause,
        });
        if (!cli.ok) expect(projectCliActionFailure(cli)).toMatchObject({
            code: failure.errorCode, message: failure.error, details, failureCause: failure.failureCause,
        });
        const tool = formatHappierMcpToolFailure(failure);
        expect(tool.isError).toBe(true);
        expect(JSON.parse(tool.content[0]?.type === 'text' ? tool.content[0].text : 'null')).toMatchObject({
            errorCode: failure.errorCode, error: failure.error, details, failureCause: failure.failureCause,
        });
        expect(JSON.stringify(failure)).not.toContain('PRIVATE_REGISTRY_OUTPUT');
        expect(requests.some(request => request.args.includes('up') || request.args.includes('pull'))).toBe(false);
    }, { prebuiltIndex: true, preapprovalIndex: true, failureOutput: { command: 'imagetools', imageReference: 'registry.example.test/web:mutable', stderr: `ERROR: ${stderr}\nPRIVATE_REGISTRY_OUTPUT` } });
});

it('preserves an unusable saved registry secret through Deploy preparation and the receipt', async () => {
    await withNativeComposeBuildFixture(async ({ project, requests }) => {
        const failure = await project.prepareImages({ planOnly: true }).then(
            () => { throw new Error('Expected the invalid registry secret to refuse Deploy preparation'); },
            error => projectDeploymentException(error),
        );
        expect(failure.errorCode).toBe('deployment_registry_secret_invalid');
        expect(readDeploymentChildResult(JSON.parse(JSON.stringify(failure)))).toMatchObject({ ok: false, errorCode: failure.errorCode });
        const receipt = projectDeploymentReceiptFailure(failure, 'admission');
        expect(readDeploymentFailureRecoveryV1(receipt.code, receipt).nextAction.destination).toBe('registryCredentials');
        expect(requests.some(({ args }) => args.includes('imagetools'))).toBe(false);
    }, { prebuiltIndex: true, preapprovalIndex: true, invalidRegistrySecret: true });
});

it('keeps an interpolated secret out of the review image failure', async () => {
    await withNativeComposeBuildFixture(async ({ project, requests }) => {
        const error: unknown = await project.prepareImages({ planOnly: true }).catch((failure: unknown) => failure);
        const failure = projectDeploymentException(error);
        expect(requests.some(request => request.args.slice(0, 3).join(' ') === 'buildx imagetools inspect')).toBe(true);
        expect(failure.details).toEqual({ kind: 'deploymentImageResolutionFailure', service: 'web',
            reason: 'deployment_image_not_found' });
        expect(failure.error).toContain('web');
        expect(JSON.stringify(failure)).not.toContain('buildkit-only-fixture-secret');
    }, { prebuiltIndex: true, preapprovalIndex: true, prebuiltSecretReference: true,
        failureOutput: { command: 'imagetools', imageReference: 'registry.example.test/buildkit-only-fixture-secret/web:mutable', stderr: 'ERROR: manifest unknown' } });
});
