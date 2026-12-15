import { buildMoveWorkflowDefinition, resolveStatelessDeploymentMoveSourceV1 } from './buildMoveWorkflowDefinition';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { describe, expect, it } from 'vitest';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows/builtins/examples';
import type { StatefulDeploymentMoveWorkflowInputV1 } from '@happier-dev/protocol/workflows/builtins/deploymentMoveV1';

describe('Machine Move Workflow authoring', () => {
    const environment = createDeploymentEnvironmentDetailV1();
    it.each([
        { services: ['web'], selected: null, expected: 'web' },
        { services: ['web', 'worker'], selected: null, expected: null },
        { services: ['web', 'worker'], selected: 'worker', expected: 'worker' },
        { services: ['web', 'worker'], selected: 'unknown', expected: null },
    ])('resolves the deployed service for destination health: $services / $selected', ({ services, selected, expected }) => {
        const original = createDeploymentReceiptDetailV1();
        const sourceIntent = { kind: 'repository' as const, projectSourceId: 'source-app', sourceRevision: 1,
            sha: 'a'.repeat(40), compose: { path: 'compose.yaml', profiles: [], services: [] } };
        const receipt = createDeploymentReceiptDetailV1({ content: { ...original.content, sourceIntent,
            ownServer: { approvedInputBasis: { v: 1, environmentId: original.deployment.environmentId, environmentRevision: 1,
                targetLinkId: original.deployment.targetLinkId, targetLinkRevision: 1, sourceIntent,
                manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
                services, profiles: [], members: [{ machineId: 'machine-a', installationId: 'installation-a' }],
                bindings: [], images: original.content.images } } } });
        expect(resolveStatelessDeploymentMoveSourceV1(receipt, environment.content, selected)).toEqual({ sourceIntent, services, primaryService: expected });
        expect(receipt.content.sourceIntent).toEqual(sourceIntent);
        expect(receipt.content.sourceIntent).not.toHaveProperty('compose.primaryService');
    });
    it('does not guess a deployed service from an unobserved source selector', () => {
        expect(resolveStatelessDeploymentMoveSourceV1(createDeploymentReceiptDetailV1(), environment.content)).toBeNull();
    });
    it.each(['named volume', 'shared bind', 'template database'] as const)('refuses recorded local data from a %s', storage => {
        const receipt = createDeploymentReceiptDetailV1();
        const { deployment, content } = receipt;
        if (content.sourceIntent.kind !== 'repository' || !content.sourceIntent.compose) throw new Error('Expected native source');
        const sourceIntent = { ...content.sourceIntent, compose: content.sourceIntent.compose };
        content.ownServer = {
            approvedInputBasis: { v: 1, environmentId: deployment.environmentId, environmentRevision: 1,
                targetLinkId: deployment.targetLinkId, targetLinkRevision: 1, sourceIntent,
                manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
                services: ['app'], profiles: [], members: [{ machineId: 'machine-a', installationId: 'installation-a' }],
                bindings: [], images: content.images },
            sources: [{ machineId: 'machine-a', installationId: 'installation-a', deploymentId: deployment.id, role: 'runtime',
                manifestFingerprint: 'manifest', manifestEntries: [], rootFingerprint: 'root',
                sharedBinds: storage === 'shared bind' ? [{ relativePath: 'data', services: ['app'] }] : [],
                ...(storage === 'named volume' ? { namedVolumes: [{ volume: 'data', physicalName: 'app_data' }] } : {}) }],
        };
        const definition = { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` };
        const environmentContent = storage === 'template database' ? { ...environment.content,
            template: { templateRef: { sourceId: 'data', itemId: 'postgres', version: '1', ref: { kind: 'version' as const, version: '1' } },
                definition, services: ['app'], data: [{ engine: 'postgres' as const, service: 'app' }] } } : environment.content;
        expect(resolveStatelessDeploymentMoveSourceV1(receipt, environmentContent)).toMatchObject({ errorCode: 'deployment_move_has_local_data' });
    });
    it.each([
        { services: ['web'], selected: null, expected: 'web' },
        { services: ['web', 'worker'], selected: null, expected: null },
        { services: ['web', 'worker'], selected: 'worker', expected: 'worker' },
    ])('resolves a retained stored definition receipt for stateless Move: $services / $selected', ({ services, selected, expected }) => {
        const original = createDeploymentReceiptDetailV1();
        const sourceIntent = { kind: 'stored' as const, contentRevision: 2,
            composeDigest: `sha256:${'b'.repeat(64)}`, document: 'services: { web: { image: nginx:1 } }',
            profiles: [], services: ['web'] };
        const receipt = createDeploymentReceiptDetailV1({ content: { ...original.content, sourceIntent,
            ownServer: { approvedInputBasis: { v: 1, environmentId: original.deployment.environmentId, environmentRevision: 1,
                targetLinkId: original.deployment.targetLinkId, targetLinkRevision: 1, sourceIntent,
                manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
                services, profiles: [], members: [{ machineId: 'machine-a', installationId: 'installation-a' }],
                bindings: [], images: original.content.images } } } });
        expect(resolveStatelessDeploymentMoveSourceV1(receipt, environment.content, selected)).toEqual({ sourceIntent, services, primaryService: expected });
    });
    it('refuses a folder receipt for stateless Move', () => {
        const original = createDeploymentReceiptDetailV1();
        const sourceIntent = { kind: 'folder' as const, workspaceId: 'workspace-a',
            manifestFingerprint: `sha256:${'d'.repeat(64)}`, fileCount: 1, totalBytes: 128, excludedPaths: [],
            compose: { path: 'compose.yaml', profiles: [], services: ['web'] } };
        const receipt = createDeploymentReceiptDetailV1({ content: { ...original.content, sourceIntent,
            ownServer: { approvedInputBasis: { v: 1, environmentId: original.deployment.environmentId, environmentRevision: 1,
                targetLinkId: original.deployment.targetLinkId, targetLinkRevision: 1, sourceIntent,
                manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
                services: ['web'], profiles: [], members: [{ machineId: 'machine-a', installationId: 'installation-a' }],
                bindings: [], images: original.content.images } } } });
        expect(resolveStatelessDeploymentMoveSourceV1(receipt, environment.content)).toBeNull();
    });
    it('authors the same public Move starter for a retained stored definition', () => {
        const environment = createDeploymentEnvironmentDetailV1();
        const sourceLink = createDeploymentTargetLinkHeaderV1({ machines: ['first', 'source', 'last'], members: [
            { machineId: 'first', installationId: 'first-install', state: 'active' },
            { machineId: 'source', installationId: 'source-install', state: 'active' },
            { machineId: 'last', installationId: 'last-install', state: 'active' },
        ] });
        const sourceIntent = { kind: 'stored' as const, contentRevision: 3,
            composeDigest: `sha256:${'c'.repeat(64)}`, document: 'services: { app: { image: nginx:1 } }',
            profiles: [], services: ['app'], primaryService: 'app' };
        const authored = buildMoveWorkflowDefinition({ environment, serverId: 'home',
            sourceLink: { ...sourceLink, source: { kind: 'host', id: 'own-server' } },
            sourceDeploymentId: 'source-receipt', sourceIntent, primaryService: 'app', sourceMachineId: 'source',
            destination: { machineId: 'destination', installationId: 'destination-install' }, requestId: 'move-stored',
        });
        expect(validateWorkflowDefinition(authored.definition)).toMatchObject({ valid: true, issues: [] });
        expect(authored.inputs.move.sourceIntent).toEqual(sourceIntent);
        expect(authored.definition).toEqual(getWorkflowStarterExamplesV1().find(example => String(example.key) === 'deployment-move')?.definition);
    });
    it('authors the same stateful starter with the exact reviewed operands and stable deploy request key', () => {
        const reviewed: StatefulDeploymentMoveWorkflowInputV1 = {
            kind: 'stateful', serverId: 'home', requestId: 'data-move', writers: [{ machineId: 'source', serviceId: 'app', expectedGeneration: 'generation' }],
            backupTarget: { serverId: 'home', environmentId: 'source-env', machineId: 'source', installationId: 'source-install',
                targetLinkId: 'source-link', deploymentId: 'source-deploy', expectedRevision: 1, configRevision: 1 },
            sourceId: 'postgres', origin: { environmentId: 'source-env', targetLinkId: 'source-link' },
            restoreTarget: { serverId: 'home', environmentId: 'dest-env', machineId: 'destination', installationId: 'dest-install',
                targetLinkId: 'dest-link', deploymentId: 'source-deploy', expectedRevision: 1,
                destination: { kind: 'database', service: 'postgres', database: 'app' } },
            cutover: { serverId: 'home', environmentId: 'source-env', expectedRevision: 1,
                contentArtifactId: 'reviewed-connect-patch', contentHeaderVersion: 1, contentBodyVersion: 1 },
            deploy: { serverId: 'home', environmentId: 'source-env', targetLinkId: 'source-link' },
            health: { environmentId: 'dest-env', machineId: 'destination', installationId: 'dest-install',
                targetLinkId: 'dest-link', deploymentId: 'dest-deploy', composeService: 'postgres' },
        };
        const authored = buildMoveWorkflowDefinition(reviewed);
        expect(validateWorkflowDefinition(authored.definition)).toMatchObject({ valid: true, issues: [] });
        expect(authored.inputs).toEqual({ dataMove: { ...reviewed,
            deploy: { ...reviewed.deploy, requestKey: 'data-move:deploy' } } });
        expect(reviewed.deploy.requestKey).toBeUndefined();
    });
    it('offers an executable Machine Move through the agent starter catalog', () => {
        const starter = getWorkflowStarterExamplesV1().find(example => String(example.key) === 'deployment-move');
        expect(starter, 'Machine Move is reachable through the same public starter used by agents').toBeDefined();
        expect(validateWorkflowDefinition(starter?.definition)).toMatchObject({ valid: true, issues: [] });
    });
    it('replaces the selected member in order without changing common Machines or the exact source commit', () => {
        const environment = createDeploymentEnvironmentDetailV1();
        const sourceLink = createDeploymentTargetLinkHeaderV1({ machines: ['first', 'source', 'last'], members: [
            { machineId: 'first', installationId: 'first-install', state: 'active' },
            { machineId: 'source', installationId: 'source-install', state: 'active' },
            { machineId: 'last', installationId: 'last-install', state: 'active' },
        ] });
        const sourceIntent = { kind: 'repository' as const, projectSourceId: 'source-app', sourceRevision: 2,
            sha: 'a'.repeat(40), compose: { path: 'compose.yaml', profiles: [], services: [], primaryService: 'app' } };
        const authored = buildMoveWorkflowDefinition({ environment, serverId: 'home',
            sourceLink: { ...sourceLink, source: { kind: 'host', id: 'own-server' } },
            sourceDeploymentId: 'source-receipt', sourceIntent, primaryService: 'app', sourceMachineId: 'source',
            destination: { machineId: 'destination', installationId: 'destination-install' }, requestId: 'move',
        });
        expect(authored.inputs.move.machines).toEqual([
            { machineId: 'first', installationId: 'first-install' },
            { machineId: 'destination', installationId: 'destination-install' },
            { machineId: 'last', installationId: 'last-install' },
        ]);
        expect(authored.inputs.move.sourceIntent).toEqual(sourceIntent);
        expect(sourceLink.machines).toEqual(['first', 'source', 'last']);
        expect(authored.definition).toEqual(getWorkflowStarterExamplesV1().find(example => String(example.key) === 'deployment-move')?.definition);
    });
});
