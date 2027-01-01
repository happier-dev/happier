import * as React from 'react';
import { Platform } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { readNewSessionDraftFromRepository, writeNewSessionDraftToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

import { buildFinishedDesign, readFinishedDesigns, useFinishedDesigns } from './useFinishedDesigns';

const artifactAction = vi.hoisted(() => ({ execute: vi.fn<Parameters<typeof readFinishedDesigns>[0]>() }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => artifactAction.execute,
}));

const appearance = vi.hoisted(() => ({ dark: false }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const runtime = await createUnistylesMock();
    return { ...runtime, useUnistyles: () => {
        const { theme, rt } = runtime.useUnistyles();
        return { theme: { ...theme, dark: appearance.dark }, rt };
    } };
});

const originalPlatform = Platform.OS;
const scope = { serverId: 'visitor-home', accountId: 'visitor-account' };
const projectSourceId = 'website';
const projectKey = 'site';
const header = (title: string) => ({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title });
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
    Platform.OS = originalPlatform;
    appearance.dark = false;
    artifactAction.execute.mockReset();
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
        { id: 'newest', title: 'New pricing', pictureUris: [], updatedAt: 8, seq: 8 },
        { id: 'older', title: 'Old pricing', pictureUris: [], updatedAt: 4, seq: 4 },
    ]);
    expect(execute).toHaveBeenNthCalledWith(1, 'artifact.list', { kind: DESIGN_WORK_ARTIFACT_KIND_V1, projectKey, sort: 'updated_desc' },
        expect.objectContaining({ serverId: scope.serverId, expectedAccountId: scope.accountId, signal }));
    expect(execute).toHaveBeenNthCalledWith(2, 'artifact.list', { kind: DESIGN_WORK_ARTIFACT_KIND_V1, projectKey, sort: 'updated_desc', cursor: 'older' },
        expect.objectContaining({ serverId: scope.serverId, expectedAccountId: scope.accountId, signal }));
});

function savedDesign() {
    const { headerVersion, ...row } = design('chosen', 'Pricing', 8);
    return {
        ...row, provenance: { projectKey, projectSourceId },
        revision: { headerVersion, bodyVersion: 3 },
        body: JSON.stringify({
            v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
            nodes: { frame: { kind: 'frame', title: 'Pricing', children: [] } },
            frames: { frame: { frameId: 'frame', frameRevision: 3, layerTree: { roots: [], nodes: {} }, stylesheet: '', styles: {} } },
            viewports: [], themeModes: [], assets: [],
        }),
    };
}

function designWithPictures(artifactId: string, seq: number) {
    const artifact = savedDesign();
    const ids = ['first', 'second', 'third', 'fourth'];
    return { ...artifact, artifactId, seq, body: JSON.stringify({
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ids, assets: [], viewports: [],
        nodes: Object.fromEntries(ids.map(id => [id, { kind: 'frame', title: id, children: [] }])),
        frames: Object.fromEntries(ids.map(id => [id, {
            frameId: id, frameRevision: seq, stylesheet: '', styles: {},
            layerTree: { roots: ['label'], nodes: { label: { kind: 'text', text: `picture-${id}-${seq}` } } },
        }])),
        themeModes: [
            { id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-picture-color': '#eeeeee' } },
            { id: 'dark', name: 'Dark', kind: 'dark', tokens: { '--sc-picture-color': '#222222' } },
        ],
    }) };
}

it('reads pictures only on demand, in order, and reuses settled pictures by revision and theme', async () => {
    const lifetime = await setup();
    Platform.OS = 'web';
    let finishFirst!: (result: Awaited<ReturnType<Parameters<typeof readFinishedDesigns>[0]>>) => void;
    const first = new Promise<Awaited<ReturnType<Parameters<typeof readFinishedDesigns>[0]>>>(resolve => { finishFirst = resolve; });
    const readIds: string[] = [];
    let revision = 8;
    artifactAction.execute.mockImplementation(async (id, input) => {
        if (id === 'artifact.list') return { ok: true, result: { items: [
            design('unreadable', 'Unreadable', 9), design('pictured', 'Pictured', revision),
        ] } };
        expect(id).toBe('artifact.get');
        const { artifactId } = input as { artifactId: string };
        readIds.push(artifactId);
        return artifactId === 'unreadable' ? first : { ok: true, result: { artifact: designWithPictures(artifactId, revision) } };
    });
    const hook = await renderHook((wanted: boolean) => useFinishedDesigns(lifetime, projectSourceId, wanted), { initialProps: false });
    expect(hook.getCurrent().map(row => row.id)).toEqual(['unreadable', 'pictured']);
    expect(readIds).toEqual([]);

    await hook.rerender(true);
    expect(readIds).toEqual(['unreadable']);
    await act(async () => {
        await import('@happier-dev/plugins-design');
        finishFirst({ ok: false, errorCode: 'not_found', error: 'not_found' });
    });
    expect(readIds).toEqual(['unreadable', 'pictured']);
    const [unreadable, pictured] = hook.getCurrent();
    expect(unreadable?.pictureUris).toEqual([]);
    expect(pictured?.pictureUris).toHaveLength(3);
    pictured?.pictureUris.forEach((uri, index) => {
        expect(uri).toMatch(/^data:image\/svg\+xml/);
        const svg = decodeURIComponent(uri);
        expect(svg).toContain(`picture-${['first', 'second', 'third'][index]}-8`);
        expect(svg).toContain('#eeeeee');
    });
    await hook.rerender(false);
    await hook.rerender(true);
    expect(hook.getCurrent()[1]?.pictureUris).toBe(pictured?.pictureUris);
    expect(readIds).toEqual(['unreadable', 'pictured']);

    appearance.dark = true;
    await hook.rerender(true);
    expect(decodeURIComponent(hook.getCurrent()[1]?.pictureUris[0] ?? '')).toContain('#222222');
    expect(readIds).toEqual(['unreadable', 'pictured', 'unreadable', 'pictured']);

    appearance.dark = false;
    await hook.rerender(true);
    expect(hook.getCurrent()[1]?.pictureUris).toBe(pictured?.pictureUris);

    revision = 10;
    await act(async () => publishHomeAccountChange(scope.serverId, ['pictured'], {
        changeKinds: ['artifact'], artifactKinds: [DESIGN_WORK_ARTIFACT_KIND_V1],
    }));
    expect(decodeURIComponent(hook.getCurrent()[1]?.pictureUris[0] ?? '')).toContain('picture-first-10');
    expect(readIds).toEqual(['unreadable', 'pictured', 'unreadable', 'pictured', 'pictured']);
});

it('cancels the outstanding read and leaves the rest unopened when the view is parked', async () => {
    const lifetime = await setup();
    Platform.OS = 'web';
    let signal: AbortSignal | undefined;
    let finish!: (result: Awaited<ReturnType<Parameters<typeof readFinishedDesigns>[0]>>) => void;
    const pending = new Promise<Awaited<ReturnType<Parameters<typeof readFinishedDesigns>[0]>>>(resolve => { finish = resolve; });
    const readIds: string[] = [];
    artifactAction.execute.mockImplementation(async (id, input, context) => {
        if (id === 'artifact.list') return { ok: true, result: { items: [design('first', 'First', 9), design('next', 'Next', 8)] } };
        signal = context?.signal;
        readIds.push((input as { artifactId: string }).artifactId);
        return pending;
    });
    let present!: React.Dispatch<React.SetStateAction<boolean>>;
    function Presentation({ children }: React.PropsWithChildren) {
        const [active, setActive] = React.useState(true);
        present = setActive;
        return React.createElement(PluginSurfaceFocusEligibilityProvider, { active, children });
    }
    const hook = await renderHook(() => useFinishedDesigns(lifetime, projectSourceId, true), { wrapper: Presentation });
    expect(readIds).toEqual(['first']);
    await act(async () => present(false));
    expect(signal?.aborted).toBe(true);
    await act(async () => finish({ ok: true, result: { artifact: designWithPictures('first', 9) } }));
    expect(readIds).toEqual(['first']);
    expect(hook.getCurrent().every(row => row.pictureUris.length === 0)).toBe(true);

    Platform.OS = 'ios';
    await act(async () => present(true));
    expect(hook.getCurrent()).toHaveLength(2);
    expect(hook.getCurrent().every(row => row.pictureUris.length === 0)).toBe(true);
    expect(readIds).toEqual(['first']);
});

it('hands off the same pinned visitor test for a Design saved by the Session or a person', async () => {
    const lifetime = await setup();
    const sessionId = 'design-session';
    const userDesign = savedDesign();
    const agentDesign = { ...userDesign, provenance: { ...userDesign.provenance, savedBy: { kind: 'agent', accountId: scope.accountId, sessionId } } };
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
