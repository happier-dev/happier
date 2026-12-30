import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeploymentActionInputSchemasV1, DeploymentActionOutputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { ScmLogListRequestSchema } from '@happier-dev/protocol/scm';
import { readPullRequestDeploymentEvidenceV1 } from '@happier-dev/protocol/actions';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentReceiptArtifactHeaderV1 } from '@happier-dev/deployments';
import { addSealingAccountHomeForTests } from '@/dev/testkit/harness/accountResourceRecipient';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createHomeGovernanceHarness, createAccountTokenForTests, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';

// Only authenticated Home HTTP, daemon transport and device credential IO are replaced.
const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: machineRpc }));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createUiDeploymentActionDeps } = await import('./deploymentActions');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { storage } = await import('@/sync/domains/state/storage');
const uiHost = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | null = null;
let serverId: string;

beforeEach(async () => {
    installHomeGovernanceBoundaries(homes);
    await homes.reset();
    serverId = await homes.addHome({ name: 'Deployment receipt observation', serverUrl: 'https://deployment-observation.test',
        serverIdentityId: 'srv_deployment_observation', accountId: 'owner', currentAccount: true, active: false });
    account = await captureLazyActionAccountContext(serverId);
});
afterEach(async () => { account?.dispose(); account = null; await homes.reset(); });

function requireAccount() {
    if (!account) throw new Error('Expected captured Account');
    return account;
}

describe('plugin composer Environment reads', () => {
    it('opens the requested funnel through the captured Account and leaves the plain Environment read metadata-only', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        const telemetryFunnel = { revision: 1, steps: [{ event: 'view' }, { event: 'checkout' }] };
        const artifact = await requireAccount().createArtifactDocument({
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Private Environment' },
            body: JSON.stringify({ ...detail.content, telemetryFunnel }),
        });
        const result = {
            ok: true,
            environment: { ...detail.environment, contentArtifactId: artifact.artifactId,
                contentHeaderVersion: artifact.revision.headerVersion, contentBodyVersion: artifact.revision.bodyVersion },
            targetLinks: detail.targetLinks.map(item => item.targetLink),
        };
        const path = `/v1/deployments/environments/${detail.environment.id}`;
        const requests: (string | null)[] = [];
        homes.answer(serverId, `GET ${path}`, { select: (_body, request) => {
            requests.push(new URL(request.url).searchParams.get('includeTelemetryFunnel'));
            return { body: result };
        } });
        const executor = createActionExecutor(createUiDeploymentActionDeps(requireAccount()));
        const address = { serverId, environmentId: detail.environment.id };
        const context = { surface: 'plugin', serverId, actionCaller: {
            kind: 'plugin', pluginId: 'happier.triage', contributionLocalId: 'surface',
        } } as const;
        const before = homes.requests.length;
        await expect(executor.execute('deployments.environments.get', address, context))
            .resolves.toEqual({ ok: true, result });
        expect(requests).toEqual([null]);
        expect(homes.requests.slice(before).filter(request => request.path.startsWith('/v1/artifacts/'))).toEqual([]);
        await expect(executor.execute('deployments.environments.get', { ...address, includeTelemetryFunnel: true }, context))
            .resolves.toEqual({ ok: true, result: { ...result, telemetryFunnel } });
        expect(requests.length).toBeGreaterThan(1);
        expect(requests.every(projection => projection === null)).toBe(true);
        expect(homes.requests.slice(before).some(request => request.path.startsWith('/v1/artifacts/'))).toBe(true);
    });
});

describe('deployment receipt observation routing', () => {
    it.each(['plain', 'e2ee'] as const)('opens exact %s receipt investigation without a controller', async mode => {
        if (mode === 'e2ee') {
            account?.dispose();
            const secret = new Uint8Array(32).fill(37);
            ({ serverId } = await addSealingAccountHomeForTests(homes, { name: 'Encrypted receipt', serverUrl: 'https://encrypted-receipt.test',
                serverIdentityId: 'srv_encrypted_receipt', accountId: 'owner', currentAccount: true, active: false,
                credentials: { token: createAccountTokenForTests('owner', { currentAccount: true }),
                    secret: encodeBase64(secret, 'base64url') } }));
            account = await captureLazyActionAccountContext(serverId);
        }
        const writer = requireAccount();
        const base = createDeploymentReceiptDetailV1();
        const failure = { phase: 'build', code: 'build_failed', failureCause: {
            phase: 'deployment.native.build.build_failed', errorClass: 'Error', errorCode: 'deployment_disk_full', httpStatus: null,
        } } as const;
        const content = { ...base.content, failure };
        const created = await writer.createArtifactDocument({
            header: createDeploymentReceiptArtifactHeaderV1('Private receipt', content), body: JSON.stringify(content),
        });
        const deployment = { ...base.deployment, state: 'failed' as const, contentArtifactId: created.artifactId,
            contentHeaderVersion: created.revision.headerVersion, contentBodyVersion: created.revision.bodyVersion };
        const path = `/v1/deployments/receipts/${deployment.id}`;
        homes.answer(serverId, `GET ${path}`, { select: (_body, request) => {
            expect(new URL(request.url).searchParams.has('projection')).toBe(false);
            return { body: { ok: true, deployment } };
        } });
        const deps = createUiDeploymentActionDeps(writer);
        const input = { serverId, environmentId: deployment.environmentId, deploymentId: deployment.id };
        const before = homes.requests.length;
        expect(await deps.deploymentAction!('deployments.receipts.get', input, {})).toEqual({ ok: true, deployment });
        expect(homes.requests.slice(before).filter(request => request.path.startsWith('/v1/artifacts/'))).toEqual([]);
        const result = DeploymentActionOutputSchemasV1['deployments.receipts.get'].parse(await deps.deploymentAction!(
            'deployments.receipts.get', { ...input, projection: 'investigation' }, {}));
        const source = base.content.sourceIntent;
        if (source.kind !== 'repository') throw new Error('Expected repository receipt fixture');
        expect(result).toEqual({ ok: true, deployment, failureSummary: expect.objectContaining({
            phase: failure.phase, code: failure.code,
        }), investigation: {
            source: { kind: 'repository', projectSourceId: source.projectSourceId, sourceRevision: source.sourceRevision, sha: source.sha },
            sourceLabel: { kind: 'repository', sha: source.sha },
            failure,
        } });
        expect(JSON.stringify(result)).not.toContain('sourceIntent');
        expect(homes.requests.slice(before).filter(request => request.path.startsWith('/v1/actions/'))).toEqual([]);
        homes.answer(serverId, `GET ${path}`, { body: { ok: true,
            deployment: { ...deployment, contentBodyVersion: deployment.contentBodyVersion + 1 } } });
        expect(await deps.deploymentAction!('deployments.receipts.get', { ...input, projection: 'investigation' }, {}))
            .toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
    });

    it('observes a compact provider receipt through the Environment controller', async () => {
        const base = createDeploymentEnvironmentDetailV1();
        const detail = createDeploymentEnvironmentDetailV1({ environment: {
            ...base.environment, controllerMachineId: 'receipt-controller',
        } });
        const environmentPath = `/v1/deployments/environments/${detail.environment.id}`;
        homes.answer(serverId, `GET ${environmentPath}`, { body: {
            ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
        } });
        const input = DeploymentActionInputSchemasV1['deployments.receipts.observe'].parse({
            serverId, environmentId: detail.environment.id, deploymentId: 'running-provider-receipt',
        });
        const result = DeploymentActionOutputSchemasV1['deployments.receipts.observe'].parse({
            ok: true, environmentId: detail.environment.id, revision: 2,
            deploymentId: input.deploymentId, deploymentRevision: 2, state: 'succeeded',
        });
        await answerExternalActionAccountForHome(homes, serverId, {
            machineId: detail.environment.controllerMachineId, actionId: 'deployments.receipts.observe', tokenEpoch: 0,
            execute: (received, context) => {
                expect(context.target).toEqual({ kind: 'machine', machineId: detail.environment.controllerMachineId });
                // The Machine knows the Home by its identity, not by this device's saved entry for it.
                expect(received).toEqual({ ...input, serverId: 'srv_deployment_observation' });
                return result;
            },
        });
        const before = homes.requests.length;
        expect(await createUiDeploymentActionDeps(requireAccount()).deploymentAction!('deployments.receipts.observe', input,
            { ...uiHost, actionRequestId: 'observe-original' })).toEqual(result);
        expect(homes.requestsFor('/v1/actions/deployments.receipts.observe')).toHaveLength(1);
        expect(homes.requests.slice(before).filter(request => request.path.startsWith('/v1/deployments/'))
            .map(request => new URL(request.path, requireAccount().endpointUrl).pathname)).toEqual([environmentPath]);
    });

    it('retains the controller refusal for a compact deployment observation read', async () => {
        const detail = createDeploymentEnvironmentDetailV1();
        homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, { body: {
            ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
        } });
        const input = DeploymentActionInputSchemasV1['deployments.observation.get'].parse({
            serverId, environmentId: detail.environment.id, targetLinkId: detail.targetLinks[0]!.targetLink.id,
        });
        const result = DeploymentActionOutputSchemasV1['deployments.observation.get'].parse({
            ok: false, error: 'deployment_content_unavailable',
        });
        await answerExternalActionAccountForHome(homes, serverId, {
            machineId: detail.environment.controllerMachineId, actionId: 'deployments.observation.get', tokenEpoch: 0,
            execute: (received, context) => {
                expect(context.target).toEqual({ kind: 'machine', machineId: detail.environment.controllerMachineId });
                // The Machine knows the Home by its identity, not by this device's saved entry for it.
                expect(received).toEqual({ ...input, serverId: 'srv_deployment_observation' });
                return result;
            },
        });
        expect(await createUiDeploymentActionDeps(requireAccount()).deploymentAction!('deployments.observation.get', input,
            uiHost)).toEqual(result);
        expect(homes.requestsFor('/v1/actions/deployments.observation.get')).toHaveLength(1);
    });
});

describe('deployment of a pull request', () => {
    async function answerDeployment() {
        const writer = requireAccount();
        const detail = createDeploymentEnvironmentDetailV1();
        const receipt = createDeploymentReceiptDetailV1();
        const source = receipt.content.sourceIntent;
        if (source.kind !== 'repository') throw new Error('Expected repository receipt fixture');
        const created = await writer.createArtifactDocument({
            header: createDeploymentReceiptArtifactHeaderV1('Private receipt', receipt.content), body: JSON.stringify(receipt.content),
        });
        const environmentId = detail.environment.id;
        const deployment = { ...receipt.deployment, environmentId, state: 'succeeded' as const, contentArtifactId: created.artifactId,
            contentHeaderVersion: created.revision.headerVersion, contentBodyVersion: created.revision.bodyVersion };
        homes.answer(serverId, `GET /v1/deployments/environments/${environmentId}`, { body: { ok: true,
            environment: { ...detail.environment, projectSourceId: source.projectSourceId },
            targetLinks: detail.targetLinks.map(({ targetLink }) => targetLink.id === detail.environment.runtimeTargetLinkId
                ? { ...targetLink, state: 'deployed', activeDeploymentId: deployment.id } : targetLink) } });
        homes.answer(serverId, `GET /v1/deployments/environments/${environmentId}/deployments`, { body: { ok: true, items: [deployment], nextCursor: null } });
        homes.answer(serverId, `GET /v1/deployments/receipts/${deployment.id}`, { body: { ok: true, deployment } });
        return { environmentId, projectSourceId: source.projectSourceId, sha: source.sha, deploymentId: deployment.id };
    }
    const read = (address: Readonly<{ environmentId: string; projectSourceId: string }>) => {
        const executor = createDefaultActionExecutor();
        return readPullRequestDeploymentEvidenceV1((actionId, input, sessionId) => executor.execute(actionId, input, { ...uiHost, serverId,
            ...(sessionId ? { defaultSessionId: sessionId, externalActionTarget: { kind: 'session' as const, sessionId } } : {}) }),
        { serverId, ...address, sessionId: 'builder', prRef: { url: 'https://github.com/team/app/pull/7' } });
    };

    it('reads it through the App\'s own executor in the building Session\'s folder', async () => {
        const live = await answerDeployment();
        const mergeCommitSha = 'd'.repeat(40);
        storage.setState({ sessions: { builder: createSessionFixture({ id: 'builder', serverId,
            metadata: { path: '/repo', machineId: 'machine', host: 'host', homeDir: '/home/user' } }) } });
        const calls: unknown[] = [];
        machineRpc.mockImplementation(async ({ machineId, method, payload }: { machineId: string; method: string; payload: { cwd: string; revisionRange?: object } }) => {
            calls.push({ machineId, method, cwd: payload.cwd });
            if (method === 'scm.pullRequest.get') return { success: true, pullRequest: {
                provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' }, title: 'Round prices',
                url: 'https://github.com/team/app/pull/7', state: 'merged', baseBranch: 'main', headBranch: 'round', mergeCommitSha } };
            // The daemon's request schema is closed.
            return ScmLogListRequestSchema.safeParse(payload).success
                ? { success: true, entries: [], revisionRange: { ...payload.revisionRange, historyComplete: true, graphRelation: 'forward', totalCount: 1 } }
                : { success: false, errorCode: 'INVALID_REQUEST' };
        });
        await expect(read(live)).resolves.toMatchObject({ kind: 'deployed', receipt: { id: live.deploymentId }, commitSha: live.sha,
            comparedCommitSha: mergeCommitSha, comparedCommitKind: 'merge', relation: 'later' });
        expect(calls).toEqual([{ machineId: 'machine', method: 'scm.pullRequest.get', cwd: '/repo' },
            { machineId: 'machine', method: 'scm.log.list', cwd: '/repo' }]);
    });

    it('passes on the refusal of a person who may not see the Environment', async () => {
        const live = await answerDeployment();
        homes.answer(serverId, `GET /v1/deployments/environments/${live.environmentId}`, { status: 403, body: { ok: false, error: 'deployment_access_denied' } });
        const refused = await read(live);
        expect(refused).toMatchObject({ ok: false });
        expect(JSON.stringify(refused)).toContain('deployment_access_denied');
    });
});
