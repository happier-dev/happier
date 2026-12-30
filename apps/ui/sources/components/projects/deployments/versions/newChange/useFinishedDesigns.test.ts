import { afterEach, expect, it, vi } from 'vitest';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

import { buildFinishedDesign, readFinishedDesigns } from './useFinishedDesigns';

const scope = { serverId: 'visitor-home', accountId: 'visitor-account' };
const projectSourceId = 'website';
const projectKey = 'site';
const header = (title: string) => ({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title, projectKey, projectSourceId });
const design = (artifactId: string, title: string, updatedAt: number) => ({
    artifactId, header: header(title), headerVersion: 2, access: 'owner', seq: updatedAt, updatedAt, createdAt: 1,
});
let home: Awaited<ReturnType<typeof activateStorageAccountScope>> | undefined;

async function setup() {
    home = await activateStorageAccountScope(scope);
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [
        { id: projectKey, serverId: scope.serverId, machineId: 'work-computer', rootPath: '/work/site',
            createdAtMs: 1, source: { sourceId: projectSourceId, revision: 1 } },
        { id: 'other', serverId: scope.serverId, machineId: 'other-computer', rootPath: '/work/other',
            createdAtMs: 1, source: { sourceId: 'different-source', revision: 1 } },
    ] });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the Account lifetime');
    return lifetime;
}

afterEach(async () => {
    await standardCleanup();
    home?.dispose();
    resetSessionDraftRepositoryForTests();
});

it('lists accessible saved Designs across the existing Project inventory pages, newest first', async () => {
    const lifetime = await setup();
    const execute = vi.fn<Parameters<typeof readFinishedDesigns>[0]>().mockResolvedValueOnce({
        ok: true, result: { items: [design('newest', 'New pricing', 8)], nextCursor: 'older' },
    }).mockResolvedValueOnce({ ok: true, result: { items: [design('older', 'Old pricing', 4)] } });
    const signal = new AbortController().signal;
    await expect(readFinishedDesigns(execute, projectKey, lifetime, signal)).resolves.toEqual([
        { id: 'newest', title: 'New pricing', pictureUri: null },
        { id: 'older', title: 'Old pricing', pictureUri: null },
    ]);
    expect(execute).toHaveBeenNthCalledWith(1, 'artifact.list', { kind: DESIGN_WORK_ARTIFACT_KIND_V1, projectKey, sort: 'updated_desc' },
        expect.objectContaining({ serverId: scope.serverId, expectedAccountId: scope.accountId, signal }));
    expect(execute).toHaveBeenNthCalledWith(2, 'artifact.list', { kind: DESIGN_WORK_ARTIFACT_KIND_V1, projectKey, sort: 'updated_desc', cursor: 'older' },
        expect.objectContaining({ serverId: scope.serverId, expectedAccountId: scope.accountId, signal }));
});

function savedDesign() {
    const { headerVersion, ...row } = design('chosen', 'Pricing', 8);
    return {
        ...row,
        revision: { headerVersion, bodyVersion: 3 },
        body: JSON.stringify({
            v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
            nodes: { frame: { kind: 'frame', title: 'Pricing', children: [] } },
            frames: { frame: { frameId: 'frame', frameRevision: 3, layerTree: { roots: [], nodes: {} }, stylesheet: '', styles: {} } },
            viewports: [], themeModes: [], assets: [],
        }),
    };
}

it('hands off the same pinned visitor test for a Design saved by the Session or a person', async () => {
    const lifetime = await setup();
    const sessionId = 'design-session';
    const userDesign = savedDesign();
    const agentDesign = { ...userDesign, provenance: { savedBy: { kind: 'agent', accountId: scope.accountId, sessionId } } };
    let artifact: typeof userDesign = agentDesign;
    const execute = vi.fn<Parameters<typeof readFinishedDesigns>[0]>().mockImplementation(async id => {
        if (id === 'artifact.get') return { ok: true, result: { artifact } };
        if (id !== ACTION_INVOKE_ACTION_ID_V1) throw new Error(`Unexpected action ${id}`);
        return { ok: true, result: { kind: 'sendResult', session: { serverId: scope.serverId, sessionId },
            result: { status: 'accepted', localId: 'accepted' } } };
    });
    const navigateToSession = vi.fn();
    const navigateToNewSession = vi.fn();
    const context = { lifetime, projectSourceId, environmentId: 'staging',
        presentation: { navigateToNewSession }, navigateToSession };
    const build = () => buildFinishedDesign('chosen', context, execute);

    await expect(build()).resolves.toEqual({ kind: 'session', sessionId });
    await expect(build()).resolves.toEqual({ kind: 'session', sessionId });
    expect(navigateToSession).toHaveBeenCalledWith(sessionId, { serverId: scope.serverId });
    expect(navigateToNewSession).not.toHaveBeenCalled();
    const action = execute.mock.calls[1]?.[1];
    expect(execute.mock.calls[3]?.[1]).toEqual(action);
    expect(action).toEqual({
        action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.mixHandoff },
        input: { sessionId, idempotencyKey: expect.any(String), visitorTest: {
            environment: { serverId: scope.serverId, projectSourceId, environmentId: 'staging' },
            key: expect.any(String),
            versions: [{ versionId: expect.any(String), selection: {
                ref: { serverId: scope.serverId, artifactId: 'chosen' }, revision: { headerVersion: 2, bodyVersion: 3 },
                frameId: 'frame', frameRevision: 3,
            } }],
        } },
    });
    if (!action || typeof action !== 'object' || !('input' in action)) throw new Error('Expected the Design handoff');
    expect(execute).toHaveBeenCalledWith('artifact.get', { artifactId: 'chosen', projectSourceId },
        expect.objectContaining({ serverId: scope.serverId, expectedAccountId: scope.accountId }));

    artifact = userDesign;
    const result = await build();
    if (result.kind !== 'opened') throw new Error(JSON.stringify(result));
    expect(navigateToSession).toHaveBeenCalledTimes(2);
    expect(navigateToNewSession).toHaveBeenCalledWith(expect.objectContaining({ draftId: result.draftId, machineId: 'work-computer' }));
    const draft = readNewSessionDraftFromRepository({ scope, draftId: result.draftId });
    expect(draft).toMatchObject({ selectedPath: '/work/site' });
    expect(draft?.composerAttachmentSeeds?.[0]).toMatchObject({
        attachmentLocalId: 'mix-selection',
        value: { value: { intent: 'visitor_test' } },
    });
    const visitorTest = (action.input as { visitorTest: { key: string } }).visitorTest;
    expect(draft?.composerAttachmentSeeds?.[0]?.value.value).toEqual({ intent: 'visitor_test', ...visitorTest });
    if (!draft) throw new Error('Expected the ordinary New Session draft');
    expect(draft.input).toContain(`variant("${visitorTest.key}", original)`);
    expect(JSON.stringify(draft)).not.toContain('stylesheet');
    writeNewSessionDraftToRepository({ scope, draftId: result.draftId, draft: { ...draft, input: 'Also keep the existing pricing links.' } });
    await expect(build()).resolves.toEqual(result);
    expect(readNewSessionDraftFromRepository({ scope, draftId: result.draftId })?.input).toBe('Also keep the existing pricing links.');
});

it('preserves the Artifact reader’s refusal and leaves the composer closed', async () => {
    const lifetime = await setup();
    const execute = vi.fn<Parameters<typeof readFinishedDesigns>[0]>().mockResolvedValue({
        ok: false, errorCode: 'not_found', error: 'not_found',
    });
    const navigateToNewSession = vi.fn();
    await expect(buildFinishedDesign('foreign', { lifetime, projectSourceId, environmentId: 'staging',
        presentation: { navigateToNewSession } }, execute)).resolves.toEqual({ kind: 'unavailable', reason: 'not_found' });
    expect(navigateToNewSession).not.toHaveBeenCalled();
});
