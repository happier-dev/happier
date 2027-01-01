import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectManifestUpdateInputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { readProjectManifestDocument, ProjectManifestFileSnapshotSchema } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestDocument';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { PROJECT_SETUP_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/projects/projectSetupV1';
import { createPlainMachineRowFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome, servedMachineActionRelayInstallationPublicKey } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';

const rpc = vi.hoisted(() => ({ machine: vi.fn() }));
// Only the remote daemon network is replaced; the Action admission and editor remain real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(rpc.machine);
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
const { createProjectManifestActionClient } = await import('@/components/projects/projectSetup/projectManifestActionClient');
const { createProjectManifestEditorModel } = await import('@/components/projects/projectSetup/projectManifestEditorModel');

const initialBytes = '{ "version": 1, "future": {"keep":true} }\n';
const present = (bytes: string, hash: string) => ({ basis: { kind: 'present' as const, hash }, document: readProjectManifestDocument(bytes) });
const detection = { entries: [], toolchains: [], devcontainers: [], coverage: 'complete' as const, diagnostics: [] };
let workspace = { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/project' };
let workspaceSequence = 0;
let inspectionReply: unknown;

describe('Project definition Actions through the UI executor', () => {
    beforeEach(async () => {
        await harness.reset();
        rpc.machine.mockReset();
        const serverId = await harness.addHome({ name: 'Project Home', serverUrl: 'https://project.test', serverIdentityId: 'srv_project_home', accountId: 'alice', currentAccount: true });
        workspace = { ...workspace, serverId, rootPath: `/project/${++workspaceSequence}` };
        inspectionReply = { definition: present(initialBytes, 'a'.repeat(64)), detection, importCandidates: [] };
        harness.answer(serverId, '/v1/actions/projects.inspect', { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'projects.inspect', requestId: envelope.requestId,
                execution: { ok: true, result: inspectionReply } }) };
        } });
        // The real Action root discovers custody before retaining the own-Machine RPC path.
        const machine = { ...createPlainMachineRowFixture({ id: workspace.machineId, accountId: 'alice' }),
            installationMlDsa65PublicKey: await servedMachineActionRelayInstallationPublicKey() };
        harness.answer(serverId, '/v1/machines', { body: [machine] });
        harness.answer(serverId, 'GET /v1/machines/machine', { body: { machine } });
        // These cases exercise direct guarded editor outcomes, not Ask-first's mounted continuation.
        // Admit that invocation through the real Account-owned settings boundary.
        harness.answer(serverId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'projects.manifest.update': ['ui'] } },
        } } } });
    });
    afterEach(() => {
        standardCleanup();
    });

    it('reads target setup readiness through original Account admission even on the own Machine', async () => {
        const { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } = await import('@happier-dev/protocol/actions/externalActionApi');
        rpc.machine.mockResolvedValue({ definition: present(initialBytes, 'a'.repeat(64)), detection, importCandidates: [],
            setupReadiness: { kind: 'unknown', code: 'project_setup_requester_review_unavailable' } });
        harness.answer(workspace.serverId, '/v1/actions/projects.inspect', { select: body => {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId: 'projects.inspect', requestId: envelope.requestId,
                execution: { ok: true, result: { definition: present(initialBytes, 'a'.repeat(64)), detection, importCandidates: [],
                    setupReadiness: { kind: 'current', reviewedEffectDigest: 'reviewed', completedAtMs: 123 } } } }) };
        } });
        const client = createProjectManifestActionClient({ workspace, expectedAccountId: 'alice', execute: createFrontDoorActionExecute(createDefaultActionExecutor()) });
        expect(await client.inspect()).toMatchObject({ setupReadiness: { kind: 'current', completedAtMs: 123 } });
        expect(rpc.machine).not.toHaveBeenCalled();
    });

    it('opens the Account setup decision through the native UI port and keeps its checkout association', async () => {
        const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowReadRequestV1Schema, buildProjectAccountRowPhysicalKeyV1 }
            = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
        const home = 'srv_project_home';
        const address = { ...workspace, serverId: home };
        const key = { kind: 'project-organization' as const, serverId: home, projectKey: workspace.workspaceId };
        const persisted = createPlainProjectAccountRowListFixture({
            workspaceRefs: [{ id: workspace.workspaceId, serverId: home, machineId: workspace.machineId,
                rootPath: workspace.rootPath, createdAtMs: 1 }],
            organizations: [{ key, revision: 0, value: {} }],
        });
        harness.answer(workspace.serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: persisted });
        harness.answer(workspace.serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`, {
            select: (body) => {
                const { key } = ProjectAccountRowReadRequestV1Schema.parse(body);
                const row = persisted.rows.find(row => buildProjectAccountRowPhysicalKeyV1(row.key) === buildProjectAccountRowPhysicalKeyV1(key));
                return { body: row ? { status: 'present', row } : { status: 'absent' } };
            },
        });
        harness.answer(workspace.serverId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'projects.setup.set': ['ui'] } },
        } } } });
        // The setup's effect is read against the checkout itself, on the computer that holds it.
        const inspections: unknown[] = [];
        await answerExternalActionAccountForHome(harness, workspace.serverId, { machineId: workspace.machineId,
            installationId: 'project-installation', actionId: 'projects.inspect', tokenEpoch: 0,
            execute: value => { inspections.push(value); return inspectionReply; } });
        const execute = createFrontDoorActionExecute(createDefaultActionExecutor());
        const input = { projectRef: { serverId: home, projectKey: workspace.workspaceId }, workspace: address,
            expectedRevision: 0, intent: { kind: 'personal', setupOverrides: null } };
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            serverId: workspace.serverId, expectedAccountId: 'alice' };
        expect(await execute('projects.setup.set', input, context)).toMatchObject({ ok: true,
            result: { ok: true, revision: 0, row: {} } });
        expect(await execute('projects.setup.set', { ...input,
            projectRef: { ...input.projectRef, projectKey: 'another-project' } }, context))
            .toMatchObject({ ok: true, result: { ok: false, errorCode: 'project_workspace_association_mismatch' } });
        expect(harness.requestsFor(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`)).toEqual([]);
        expect(harness.requestsFor(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`).map(request => request.input)).toMatchObject([
            { key: { kind: 'workspace-ref', serverId: home, id: workspace.workspaceId } },
            { key },
            { key: { kind: 'workspace-ref', serverId: home, id: workspace.workspaceId } },
        ]);
        expect(inspections).toEqual([{ workspace: address, read: { kind: 'editor', target: 'repository' } }]);
        expect(rpc.machine).not.toHaveBeenCalled();

        const sourceId = 'shared-source';
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const contentRevision = { headerVersion: 1, bodyVersion: 1 };
        harness.answer(workspace.serverId, `/v1/projects/sources/${sourceId}`, { body: {
            ok: true, canManage: false, source: { id: sourceId, name: 'Shared setup', revision: 1, owner: { kind: 'account', accountId: 'author' }, createdByAccountId: 'author',
                audience: [], attachments: [{ purpose: 'setup', ref: { kind: 'doc', artifactId }, contentRevision }] },
        } });
        const path = `/v1/artifacts/${artifactId}`;
        harness.answer(workspace.serverId, path, { status: 404, body: { error: 'not_found' } });
        harness.answer(workspace.serverId, `${path}?projectSourceId=${sourceId}`, { body: {
            id: artifactId, ownerAccountId: 'author', access: 'view', encryptionMode: 'plain', publicAudience: 'none',
            header: encodePlainArtifactStoredContent({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1 }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1, manifest: { version: 1 } }) }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ...contentRevision, seq: 1, createdAt: 1, updatedAt: 1,
        } });
        // A stale approved selection returns the setup owner's typed change, even when the
        // member can only read its protected publication through the exact Source parent.
        expect(await execute('projects.setup.set', { ...input, intent: { kind: 'accept', sourceId,
            expectedSelection: { sourceId, contentRevision, digest: 'b'.repeat(64) },
        } }, context)).toMatchObject({ ok: true, result: { ok: false, errorCode: 'project_setup_effect_changed' } });
    });

    it('inspects, imports qualified references and saves exact draft bytes in the addressed Home without a Session', async () => {
        const signal = new AbortController().signal;
        const definition = present(initialBytes, 'a'.repeat(64));
        inspectionReply = { definition, detection, importCandidates: [] };
        const client = createProjectManifestActionClient({ workspace, expectedAccountId: 'alice', signal, execute: createFrontDoorActionExecute(createDefaultActionExecutor()) });
        const inspected = await client.inspect({ kind: 'editor' });
        const model = createProjectManifestEditorModel({ workspace, expectedAccountId: 'alice', definition: ProjectManifestFileSnapshotSchema.parse(inspected.definition), actions: client });
        model.importNative({ usage: 'script', name: 'build', source: { kind: 'pluginNative', adapter: { pluginId: 'example.pixi', localId: 'tasks' }, file: 'pixi.toml', target: 'build' } });
        model.importToolchain({ kind: 'pluginToolchain', adapter: { pluginId: 'example.pixi', localId: 'toolchain' }, configPath: 'pixi.toml' });
        const bytes = model.getSnapshot().draft.bytes;
        const document = readProjectManifestDocument(bytes);
        if (document.status !== 'valid') throw new Error('Expected valid imported document');
        rpc.machine.mockResolvedValueOnce({ status: 'saved', basis: { kind: 'present', hash: 'b'.repeat(64) }, document });
        expect((await model.save())?.status).toBe('saved');
        expect(model.getSnapshot().dirty).toBe(false);
        expect(rpc.machine.mock.calls.map(([request]) => ({ method: request.method, payload: request.payload, serverId: request.serverId,
            machineId: request.machineId, accountId: request.accountId, signal: request.signal }))).toEqual([
            // Account admission composes caller cancellation with retirement; identity is not a transport contract.
            { method: 'daemon.projects.manifest.update.v1', payload: { workspace, expectedBasis: definition.basis, bytes }, serverId: workspace.serverId, machineId: 'machine', accountId: 'alice', signal: expect.any(AbortSignal) },
        ]);
        expect(ProjectManifestUpdateInputSchema.parse(rpc.machine.mock.calls[0][0].payload).bytes).toBe(bytes);
        expect(ExternalActionRequestEnvelopeV1Schema.parse(harness.requestsFor('/v1/actions/projects.inspect')[0].input).input)
            .toEqual({ workspace: { ...workspace, serverId: 'srv_project_home' }, read: { kind: 'editor' } });
    });

    it('rejects extra mutation authority fields before transport and retains real conflict and refusal outcomes', async () => {
        const execute = createFrontDoorActionExecute(createDefaultActionExecutor());
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: workspace.serverId,
            externalActionTarget: { kind: 'machine' as const, machineId: 'machine' } };
        const rejected = await execute('projects.manifest.update', { workspace, expectedBasis: { kind: 'absent' }, bytes: '{"version":1}', overwrite: true }, context);
        expect(rejected, JSON.stringify(rejected))
            .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        expect(rpc.machine).not.toHaveBeenCalled();
        const client = createProjectManifestActionClient({ workspace, expectedAccountId: 'alice', execute });
        const current = present('{"version":1,"future":"outside"}', 'c'.repeat(64));
        const model = createProjectManifestEditorModel({ workspace, expectedAccountId: 'alice', definition: present(initialBytes, 'a'.repeat(64)), actions: client });
        model.setRaw('{"version":1,"future":"draft"}\n');
        rpc.machine.mockResolvedValueOnce({ status: 'conflict', current });
        expect((await model.save())?.status).toBe('conflict');
        expect(model.getSnapshot()).toMatchObject({ conflict: current, draft: { bytes: '{"version":1,"future":"draft"}\n' }, dirty: true });
        model.reviewCurrentBasis();
        rpc.machine.mockResolvedValueOnce({ status: 'refused', code: 'access_denied' });
        expect((await model.save())?.status).toBe('refused');
        expect(model.getSnapshot()).toMatchObject({ dirty: true, error: { code: 'access_denied' } });
        expect(rpc.machine.mock.calls[1][0].payload.expectedBasis).toEqual(current.basis);
    });

    it('retains the draft and refuses another Account before it reaches the daemon', async () => {
        const client = createProjectManifestActionClient({ workspace, expectedAccountId: 'alice', execute: createFrontDoorActionExecute(createDefaultActionExecutor()) });
        const definition = present(initialBytes, 'a'.repeat(64));
        inspectionReply = { definition, detection, importCandidates: [] };
        const inspected = await client.inspect({ kind: 'editor' });
        const model = createProjectManifestEditorModel({ workspace, expectedAccountId: 'alice', definition: ProjectManifestFileSnapshotSchema.parse(inspected.definition), actions: client });
        model.setRaw('{"version":1,"future":"Alice draft"}');
        await harness.switchAccount(workspace.serverId, 'bob');
        expect(await model.save()).toBeNull();
        expect(model.getSnapshot()).toMatchObject({ draft: { bytes: '{"version":1,"future":"Alice draft"}' },
            dirty: true, error: { code: 'action_account_scope_changed' } });
        expect(rpc.machine).not.toHaveBeenCalled();
        expect(harness.requestsFor('/v1/actions/projects.inspect')).toHaveLength(1);
    });
});
