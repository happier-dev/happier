import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { admitUseDeploymentDefinition, resolveDeploymentDefinitionRoleForHost } from './deploymentDefinitionAdmission';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import * as persistence from '@/persistence';
import { createDeploymentTargetRoleAdmissionFixture } from './targets/deploymentTargetRoleAdmission.testkit';
import { DeploymentPlatformContentV1Schema, type DeploymentPlatformContentV1 } from '@happier-dev/protocol/deployments/deploymentReceiptContentV1';
import { admitDeploymentSourceIntent } from './deploymentSourceAdmission';
import { readDeploymentSourceIntentForHost } from './readDeploymentSourceIntentForHost';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';

/** The source a platform Deploy prepares from the saved repository; only the Home and the Git host are substituted. */
async function prepareSavedRepository(environment: DeploymentEnvironmentDetailV1) {
    const source = { id: environment.environment.projectSourceId, revision: 1, name: 'App', owner: { kind: 'account', accountId: 'owner' },
        audience: [], createdByAccountId: 'owner', createdAt: 1, attachments: [], repository: { protocol: 'https',
            provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
            repository: { nameWithOwner: 'example/app', cloneUrl: 'https://github.com/example/app.git' } } };
    vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { ok: true, source,
        canManage: false, canManageOwner: false, canManageSessionDefaults: false } });
    const { sourceIntent } = await readDeploymentSourceIntentForHost({ request: { environment, context: {}, requireWorkspace: false },
        host: { credentials: { token: 'fixture', encryption: null }, serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'controller',
            async assertAuthority() {}, resolveRepositoryRef: async () => 'a'.repeat(40),
            async resolveRequesterIdentity() { throw new Error('The platform builds the branch itself'); } } });
    if (sourceIntent.kind !== 'repository') throw new Error('Expected a prepared repository source');
    return sourceIntent;
}

describe('deployment definition authority provenance', () => {
    afterEach(() => vi.restoreAllMocks());
    it('retains a rollback receipt without ingress after Manage adds Environment ingress', () => {
        const environment = createDeploymentEnvironmentDetailV1();
        environment.content.ingress = { kind: 'edgeCaddy', edgeMachineId: 'edge' };
        const content = createDeploymentReceiptDetailV1().content;
        const link = environment.targetLinks[0]!.targetLink;
        content.machines = link.machines;
        content.buildMachineId = environment.environment.buildMachineId ?? environment.environment.controllerMachineId;
        delete content.ingress;
        expect(() => admitUseDeploymentDefinition(environment, content, link.id, structuredClone(content))).not.toThrow();
    });
    // Platform candidates record the method the link's resolver selected. A Use
    // member's full-input Deploy must consume that same resolution, not re-derive it.
    it.each([
        ['unrecorded link', undefined, 'gitIntegration', true],
        ['recorded Git integration', 'gitIntegration', 'gitIntegration', true],
        ['recorded upload', 'upload', 'upload', true],
        ['override of a recorded upload', 'upload', 'gitIntegration', false],
    ] as const)('admits a Use platform Deploy over a repository definition for %s', async (_name, recorded, method, admitted) => {
        const { state, input } = createDeploymentTargetRoleAdmissionFixture('deploy');
        const environment = state.environment;
        const row = environment.targetLinks.find(item => item.targetLink.id === input.targetLinkId)!;
        if (recorded) row.content = { ...row.content, sourceMethod: recorded };
        const content = DeploymentPlatformContentV1Schema.parse({ ...state.receipt.content,
            sourceIntent: await prepareSavedRepository(environment), sourceMethod: method });
        const admit = () => admitUseDeploymentDefinition(environment, content, input.targetLinkId);
        if (admitted) expect(admit).not.toThrow();
        else expect(admit).toThrow('action_forbidden');
    });
    it('refuses a Use Deploy of another repository or other build choices, and keeps a rollback exact', async () => {
        const { state, input } = createDeploymentTargetRoleAdmissionFixture('deploy');
        const { environment } = state;
        environment.content.definition = { kind: 'repository', ref: 'main', compose: { path: 'compose.yaml', profiles: [], services: ['app'] } };
        const source = await prepareSavedRepository(environment);
        const content = DeploymentPlatformContentV1Schema.parse({ ...state.receipt.content, sourceIntent: source, sourceMethod: 'gitIntegration' });
        const admit = (sourceIntent: DeploymentPlatformContentV1['sourceIntent'], retained?: DeploymentPlatformContentV1) => () =>
            admitUseDeploymentDefinition(environment, { ...content, sourceIntent }, input.targetLinkId, retained);
        expect(admit(source)).not.toThrow();
        const { compose: _saved, ...withoutCompose } = source;
        for (const other of [{ ...source, projectSourceId: 'another-project-source' }, { ...source, compose: { ...source.compose!, path: 'other.yaml' } }, withoutCompose]) {
            expect(admit(other)).toThrow('action_forbidden');
        }
        expect(admit(source, content)).not.toThrow();
        expect(admit({ ...source, sha: 'b'.repeat(40) }, content)).toThrow('action_forbidden');
    });
    it('admits a Use platform Deploy from the saved folder while retaining exact receipt pins', () => {
        const { state, input } = createDeploymentTargetRoleAdmissionFixture('deploy');
        const { environment } = state;
        environment.content.definition = { kind: 'folder', workspaceId: 'saved-folder' };
        const row = environment.targetLinks.find(item => item.targetLink.id === input.targetLinkId)!;
        row.content = { ...row.content, sourceMethod: 'upload' };
        const source = {
            kind: 'folder' as const, workspaceId: 'saved-folder',
            manifestFingerprint: `sha256:${'a'.repeat(64)}`, fileCount: 1, totalBytes: 12, excludedPaths: [],
        };
        const receipt = DeploymentPlatformContentV1Schema.parse(state.receipt.content);
        const content: DeploymentPlatformContentV1 = { ...receipt, sourceIntent: source, sourceMethod: 'upload' };
        expect(() => admitUseDeploymentDefinition(environment, content, input.targetLinkId)).not.toThrow();
        const savedCopies = structuredClone(environment);
        savedCopies.content.definition = { kind: 'folder', workspaceId: 'saved-folder',
            copiesPerComputer: [{ service: 'web', copies: 2 }] };
        expect(() => admitUseDeploymentDefinition(savedCopies, content, input.targetLinkId)).not.toThrow();
        expect(() => admitDeploymentSourceIntent(savedCopies, source)).not.toThrow();
        expect(() => admitUseDeploymentDefinition(environment, {
            ...content, sourceIntent: { ...source, workspaceId: 'different-folder' },
        }, input.targetLinkId)).toThrow('action_forbidden');
        expect(() => admitUseDeploymentDefinition(environment, {
            ...content, sourceIntent: { ...source, includeEnvFiles: true as const },
        }, input.targetLinkId)).toThrow('action_forbidden');
        expect(() => admitUseDeploymentDefinition(environment, content, input.targetLinkId, structuredClone(content))).not.toThrow();
        expect(() => admitUseDeploymentDefinition(environment, {
            ...content, sourceIntent: { ...source, manifestFingerprint: `sha256:${'b'.repeat(64)}` },
        }, input.targetLinkId, content)).toThrow('action_forbidden');
    });
    it('consumes signed grants, never a synthesized role on an older foreign root', async () => {
        const identity = createFilesystemEffectAdmission({ resolveHomeServerIdentityId: async () => 'home',
            resolveHostIdentity: async () => ({ machineId: 'machine-a', installationId: 'installation-a', custodianAccountId: 'owner' }) });
        const host = { serverId: 'home', machineId: 'machine-a', async resolveRequesterIdentity(context: RpcActionExecutorContext) {
            const requester = await identity.resolveActionRequester!(context);
            try { return requester.identity; } finally { await requester.dispose(); }
        } };
        const target = { kind: 'machine' as const, machineId: 'machine-a' };
        const envelope = { v: 1 as const, requestId: 'definition-grant', target,
            input: { serverId: 'home', environmentId: 'environment' } };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-root', binding: {
            serverIdentityId: 'home', accountId: 'member', authentication: { kind: 'account', tokenEpoch: 1 },
            actionId: 'deployments.deploy', requestId: envelope.requestId, target, machineId: 'machine-a',
            installationId: 'installation-a', custodianAccountId: 'owner', accountEncryptionMode: 'plain',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } });
        const context: RpcActionExecutorContext = { authority: 'present_user', signal: new AbortController().signal,
            externalActionExecutionAuthorization: authorization,
            machineAdmission: { actorAccountId: 'member', custodianAccountId: 'owner', machineId: 'machine-a',
                installationId: 'installation-a', role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true };
        // This would become Manage if an operation-selected machineAdmission
        // were mistaken for the absent signed Home fact.
        await expect(resolveDeploymentDefinitionRoleForHost(context, host)).rejects.toMatchObject({ code: 'action_forbidden' });
        const routingParent = ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization,
            binding: { ...authorization.binding, actionId: 'machines.setup.plan', machineId: 'routing-host',
                target: { kind: 'machine', machineId: 'routing-host' }, admittedMachineRole: 'manage' } });
        // Selecting Manage in a local context is not an admitted target Plan.
        await expect(resolveDeploymentDefinitionRoleForHost({ ...context, externalActionExecutionAuthorization: routingParent }, host))
            .rejects.toMatchObject({ code: 'action_forbidden' });
        for (const role of ['use', 'manage'] as const) {
            const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization,
                binding: { ...authorization.binding, admittedMachineRole: role } });
            await expect(resolveDeploymentDefinitionRoleForHost({ ...context, externalActionExecutionAuthorization: signed }, host))
                .resolves.toBe(role);
        }
        // OS persistence must not re-decide the already admitted Home.
        vi.spyOn(persistence, 'readSettings').mockRejectedValue(new Error('Admitted Home must not re-read profiles'));
        await expect(resolveDeploymentDefinitionRoleForHost({ ...context,
            serverId: 'local-home', serverIdentityId: 'srv_fixture_home',
            externalActionExecutionAuthorization: { ...authorization, binding: { ...authorization.binding,
                serverIdentityId: 'srv_fixture_home', admittedMachineRole: 'use' } } },
        { ...host, serverId: 'local-home' })).resolves.toBe('use');
        await expect(resolveDeploymentDefinitionRoleForHost({}, host)).rejects.toMatchObject({ code: 'action_forbidden' });
        const ownerAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization,
            binding: { ...authorization.binding, accountId: 'owner' } });
        await expect(resolveDeploymentDefinitionRoleForHost({ ...context, externalActionExecutionAuthorization: ownerAuthorization,
            machineAdmission: { ...context.machineAdmission!, actorAccountId: 'owner' } }, host)).resolves.toBe('manage');
    });
});
