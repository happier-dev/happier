import { readPluginUiExecutableConsumerDemand } from '../../reactNative/clientExecutableConsumerDemand';
import { describe, expect, it } from 'vitest';
import { EntityDropOutcomeV1Schema, type EntityDropAdmissionV1, type EntityDropOutcomeV1, type PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { createEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropRuntime';
import { createPluginEntityDragDropBinding, executeMountedPluginEntityDropAction, settlePluginEntityDropActionResult, type PluginEntityDragSourceRegistration, type PluginEntityDropTargetRegistration } from './pluginEntityDragDropBinding';
import { createPluginSurfaceHostApiError } from '../createPluginSurfaceHostApi';
import { PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import { PluginDragSourceContributionV1Schema, PluginDropTargetContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/entityDragDrop';
import { createPluginUiClientExecutableRegistrationIndex, resolvePluginUiClientDragSourceRegistration, resolvePluginUiClientDropTargetRegistration } from '../../reactNative/clientExecutableContributions';
import { plugin as authorPlugin, activate as activateAuthorPlugin } from '../../../../../../../packages/plugin-sdk/fixtures/authoring-inference/entityDragDrop';
import { createHostedEntityDragDropHandlers } from '../../hostApi/hostedEntityDragDrop';
import { createPluginSurfaceHostApi } from '../createPluginSurfaceHostApi';

const scope = { serverId: 'home', accountId: 'account' };
const effect: EntityDropAdmissionV1 = { status: 'allowed', effect: { actionId: 'plugin:acme.board/add', input: { title: 'Issue' }, preview: { verb: 'Add', target: 'Board' } } };
function fixture(pluginId = 'acme.board') {
    const runtime = createEntityDragDropRuntime();
    const writes: PluginUiJsonValueV1[] = [];
    let current = true;
    let admission = effect;
    const source: PluginEntityDragSourceRegistration = {
        descriptor: { id: 'issue', title: 'Issue', client: { artifactId: 'ui', exportName: 'activate' }, platforms: ['web'], referenceSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false } },
        describe: () => ({ title: 'Issue' }), isCurrent: () => current,
    };
    const target: PluginEntityDropTargetRegistration = {
        descriptor: { id: 'board', title: 'Board', client: { artifactId: 'ui', exportName: 'activate' }, platforms: ['web'], acceptedKinds: [`plugin:${pluginId}/issue`, 'session'], actions: [{ kind: 'plugin', action: 'add' }] },
        resolve: () => admission, isCurrent: () => current,
    };
    const binding = createPluginEntityDragDropBinding({ runtime, pluginId, mountKey: 'surface', scope,
        isCurrent: () => current, readSource: () => source, readTarget: () => target,
        executeAction: async (_action, input) => { writes.push(input); return { status: 'applied' }; } });
    return { runtime, binding, writes, setCurrent: (next: boolean) => { current = next; }, setAdmission: (next: EntityDropAdmissionV1) => { admission = next; } };
}
describe('mounted plugin entity bridge', () => {
    it('shares executable demand across mounted consumers and withdraws it with their binding', () => {
        const state = fixture();
        const first = state.binding.demandSource('issue');
        const second = state.binding.demandSource('issue');
        const snapshot = readPluginUiExecutableConsumerDemand(scope);
        expect(snapshot).toEqual(new Set(['dragSources/acme.board/issue']));
        expect(readPluginUiExecutableConsumerDemand({ ...scope, accountId: 'other' }).size).toBe(0);
        first();
        expect(readPluginUiExecutableConsumerDemand(scope)).toBe(snapshot);
        second();
        expect(readPluginUiExecutableConsumerDemand(scope).size).toBe(0);
        state.binding.demandTarget('board');
        state.binding.dispose();
        expect(readPluginUiExecutableConsumerDemand(scope).size).toBe(0);
    });
    it.each(['pointer', 'keyboard', 'chooser'] as const)('preserves the author-declared domain outcome through %s drop and one pending Action', async route => {
        const runtime = createEntityDragDropRuntime();
        const sourceRegistration: PluginEntityDragSourceRegistration = {
            descriptor: { id: 'issue', title: 'Issue', client: { artifactId: 'ui', exportName: 'activate' }, platforms: ['web'], referenceSchema: { type: 'string' } },
            describe: () => ({ title: 'Issue' }), isCurrent: () => true,
        };
        const targetRegistration: PluginEntityDropTargetRegistration = {
            descriptor: { id: 'board', title: 'Board', client: { artifactId: 'ui', exportName: 'activate' }, platforms: ['web'], acceptedKinds: ['plugin:acme.board/issue'], actions: [{ kind: 'plugin', action: 'add' }] },
            resolve: () => effect, isCurrent: () => true,
            // A separately authored Action uses the public outcome schema as its domain result.
            settle: result => EntityDropOutcomeV1Schema.parse(result),
        };
        const surface = { pluginId: 'acme.board', contributionId: 'review', surfaceId: 'board', placement: 'sessionPane' as const, platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };
        let writes = 0;
        let complete!: (result: PluginUiJsonValueV1) => void;
        const hostApi = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: {
            executeAction: async () => { writes++; return new Promise(resolve => { complete = resolve; }); },
        } });
        const binding = createPluginEntityDragDropBinding({ runtime, pluginId: 'acme.board', mountKey: 'settlement', scope, isCurrent: () => true,
            readSource: () => sourceRegistration, readTarget: () => targetRegistration,
            executeAction: (action, input, settle) => executeMountedPluginEntityDropAction({ hostApi, surfaceContext: surface }, action, input, settle) });
        const source = binding.mountSource({ mountId: 'source', sourceId: 'issue', reference: 'issue-1' })!;
        const target = binding.mountTarget({ mountId: 'target', targetId: 'board', getBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }) })!;
        try {
            const outcomes: readonly EntityDropOutcomeV1[] = [
                { status: 'refused', reason: { code: 'unsupportedOperation', message: 'Unsupported operation' } },
                { status: 'unknown', reason: { code: 'responseLost', message: 'Check before trying again' } },
                { status: 'applied' },
            ];
            for (const outcome of outcomes) {
                const before = writes;
                const carry = route === 'chooser' ? null : source.begin(route)!;
                if (route === 'pointer') carry!.move({ x: 20, y: 20 });
                else if (carry) carry.choose(target.id);
                const pending = carry ? carry.release() : runtime.perform(source.id, target.id, undefined, 'chooser');
                await Promise.resolve();
                expect(runtime.getSnapshot().phase).toBe('pending');
                complete(outcome);
                expect(await pending).toEqual(outcome);
                expect(runtime.getSnapshot().outcome).toEqual(outcome);
                expect(writes - before).toBe(1);
            }
        } finally { binding.dispose(); }
    });
    it('mounts external author callbacks and admits host Session, repository file and custom reference to their declared Action', async () => {
        const index = createPluginUiClientExecutableRegistrationIndex();
        const activation = index.createScope({ pluginId: authorPlugin.manifest.id, pluginVersion: authorPlugin.manifest.version, contributes: authorPlugin.manifest.contributes ?? {},
            target: { artifactId: 'entity-runtime', exportName: 'activate', platform: 'web' }, executionOrigin: null, occurrenceId: 'author-occurrence', lifecycle: { signal: new AbortController().signal, isCurrent: () => true } });
        activateAuthorPlugin(activation.api);
        const sourceDefinition = PluginDragSourceContributionV1Schema.parse(authorPlugin.manifest.contributes?.dragSources?.[0]);
        const targetDefinition = PluginDropTargetContributionV1Schema.parse(authorPlugin.manifest.contributes?.dropTargets?.[0]);
        const projectedSource = { id: `${authorPlugin.manifest.id}/${sourceDefinition.id}`, pluginId: authorPlugin.manifest.id, pluginVersion: authorPlugin.manifest.version, occurrenceId: 'author-occurrence', definition: sourceDefinition };
        const projectedTarget = { id: `${authorPlugin.manifest.id}/${targetDefinition.id}`, pluginId: authorPlugin.manifest.id, pluginVersion: authorPlugin.manifest.version, occurrenceId: 'author-occurrence', definition: targetDefinition };
        const runtime = createEntityDragDropRuntime();
        const admitted: unknown[] = [];
        const binding = createPluginEntityDragDropBinding({ runtime, pluginId: authorPlugin.manifest.id, mountKey: 'external-author', scope, isCurrent: activation.isCurrent,
            subscribeRegistrations: index.subscribe, isSourceDeclared: () => true, isTargetDeclared: () => true,
            readSource: () => { const resolved = resolvePluginUiClientDragSourceRegistration({ source: projectedSource, platform: 'web', reader: index }); return resolved ? { descriptor: sourceDefinition, describe: resolved.runtime.describe, isCurrent: resolved.registration.lifecycle.isCurrent } : null; },
            readTarget: () => { const resolved = resolvePluginUiClientDropTargetRegistration({ target: projectedTarget, platform: 'web', reader: index }); return resolved ? { descriptor: targetDefinition, resolve: resolved.runtime.resolve, isCurrent: resolved.registration.lifecycle.isCurrent } : null; },
            executeAction: async (action, input) => { admitted.push({ action, input }); return { status: 'applied' }; } });
        const ready = binding.waitForSourceRegistration(sourceDefinition.id);
        const hosted = createHostedEntityDragDropHandlers({ binding, isCurrent: activation.isCurrent, readSessionItem: () => null });
        const surface = { pluginId: authorPlugin.manifest.id, contributionId: 'review', surfaceId: 'waiting', placement: 'sessionPane' as const, platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };
        const hostApi = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: hosted.handlers });
        const send = (payload: PluginUiJsonValueV1) => hostApi.handleRequest({ version: 1, requestId: 'waiting', surface, method: 'updateEntityDragDrop', payload });
        const pendingMount = send({ kind: 'mountSource', mountId: 'retired-before-ready', sourceId: sourceDefinition.id, reference: 'Issue 42' });
        const pendingBegin = send({ kind: 'begin', mountId: 'retired-before-ready', input: 'keyboard', pointer: { x: 0, y: 0 }, viewport: { width: 100, height: 100 } });
        hosted.dispose();
        expect(binding.mountSource({ mountId: 'early', sourceId: sourceDefinition.id, reference: 'Issue 42' })).toBeNull();
        activation.commit();
        expect(await ready).toBe(true);
        expect(await pendingMount).toMatchObject({ code: 'unavailable' });
        expect(await pendingBegin).toMatchObject({ code: 'unavailable' });
        expect(runtime.begin(binding.runtimeMountId('retired-before-ready'))).toBeNull();
        expect(admitted).toEqual([]);
        const custom = binding.mountSource({ mountId: 'issue', sourceId: sourceDefinition.id, reference: 'Issue 42' })!;
        binding.mountTarget({ mountId: 'review', targetId: targetDefinition.id, getBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }) });
        runtime.registerSource({ id: 'session', scope, isCurrent: () => true, getItem: () => ({ kind: 'session', scope, address: { serverId: 'home', sessionId: 's1' } }) });
        runtime.registerSource({ id: 'file', scope, isCurrent: () => true, getItem: () => ({ kind: 'repository-file', scope, machineId: 'machine', path: '/repo/issue.ts' }) });
        for (const sourceId of [custom.id, 'session', 'file']) {
            const carry = runtime.begin(sourceId)!; carry.move({ x: 20, y: 20 });
            expect(await carry.release()).toEqual({ status: 'applied' });
        }
        const foreignScope = { serverId: 'other-home', accountId: 'other-account' };
        runtime.registerSource({ id: 'foreign-session', scope: foreignScope, isCurrent: () => true,
            getItem: () => ({ kind: 'session', scope: foreignScope, address: { serverId: foreignScope.serverId, sessionId: 's1' } }) });
        const foreign = runtime.begin('foreign-session')!;
        foreign.move({ x: 20, y: 20 });
        expect(await foreign.release()).toMatchObject({ status: 'refused', reason: { code: 'scope-mismatch' } });
        expect(admitted).toHaveLength(3);
        expect(admitted).toEqual(expect.arrayContaining([expect.objectContaining({ action: { pluginId: authorPlugin.manifest.id, localId: 'add' } })]));
        binding.dispose(); await activation.unwind();
    });
    it('does not claim an approval artifact or lost Action acknowledgement applied a mutation', () => {
        expect(settlePluginEntityDropActionResult({ status: 'refused', reason: 'todo_reorder_conflict' }, 'tasks.internal.reorder')).toMatchObject({ status: 'refused', reason: { code: 'todo_reorder_conflict' } });
        expect(settlePluginEntityDropActionResult({ status: 'unknown', reason: 'task_receipt_incomplete' }, 'tasks.internal.reorder')).toMatchObject({ status: 'unknown' });
        expect(settlePluginEntityDropActionResult({ status: 'unavailable' }, 'tasks.internal.reorder')).toMatchObject({ status: 'refused' });
        expect(settlePluginEntityDropActionResult({ kind: 'approval_request_created', artifactId: 'approval-1' }, 'teams.members.remove')).toMatchObject({ status: 'refused', reason: { code: 'approval_required' } });
        expect(settlePluginEntityDropActionResult(createPluginSurfaceHostApiError('unavailable', [PLUGIN_ACTION_OUTCOME_UNKNOWN_CODE]), 'teams.members.remove')).toMatchObject({ status: 'unknown' });
        expect(settlePluginEntityDropActionResult(createPluginSurfaceHostApiError('timeout'), 'teams.members.remove')).toMatchObject({ status: 'unknown' });
        expect(settlePluginEntityDropActionResult(createPluginSurfaceHostApiError('unavailable'), 'teams.members.remove')).toMatchObject({ status: 'refused' });
        expect(settlePluginEntityDropActionResult({ kind: 'approval_request_created', artifactId: 'ordinary plugin data' }, { pluginId: 'acme.board', localId: 'add' })).toEqual({ status: 'applied' });
    });
    it('validates references and executes declared effects through the same realm owner', async () => {
        const f = fixture();
        expect(f.binding.mountSource({ mountId: 'bad', sourceId: 'issue', reference: { id: 'x', token: 'not-allowed' } })).toBeNull();
        const source = f.binding.mountSource({ mountId: 'source', sourceId: 'issue', reference: { id: 'x' } });
        expect(source).not.toBeNull();
        const target = f.binding.mountTarget({ mountId: 'target', targetId: 'board', getBounds: () => ({ x: 10, y: 10, width: 30, height: 30 }) });
        expect(target).not.toBeNull();
        const carry = source!.begin()!;
        carry.move({ x: 20, y: 20 });
        expect(f.runtime.getSnapshot().admission).toEqual(effect);
        expect(await carry.release()).toEqual({ status: 'applied' });
        expect(f.writes).toEqual([{ title: 'Issue' }]);
    });
    it("says a plugin's refused drop in the reader's language and keeps what the plugin said", async () => {
        const { getTranslationValue, preloadTranslations, setPreferredLanguageFromSettings } = await import('@/text');
        await preloadTranslations('de');
        setPreferredLanguageFromSettings('de');
        try {
            const f = fixture('happier.database');
            const source = f.binding.mountSource({ mountId: 'source', sourceId: 'issue', reference: { id: 'x' } })!;
            f.binding.mountTarget({ mountId: 'target', targetId: 'board', getBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }) });
            f.setAdmission({ status: 'refused', reason: { code: 'database_connection_refused', message: 'orders.example refused the connection.' } });
            const carry = source.begin()!;
            carry.move({ x: 20, y: 20 });
            expect(f.runtime.getSnapshot().admission).toEqual({ status: 'refused', reason: { code: 'database_connection_refused',
                message: `${getTranslationValue('plugins.database.failure.database_connection_refused', 'de')}\norders.example refused the connection.` } });
        } finally { setPreferredLanguageFromSettings('en'); }
    });
    it('refuses undeclared Actions, nested refusal and retired occurrences without writes', async () => {
        const f = fixture();
        const source = f.binding.mountSource({ mountId: 'source', sourceId: 'issue', reference: { id: 'x' } })!;
        const parent = f.binding.mountTarget({ mountId: 'parent', targetId: 'board', getBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }) })!;
        const child = f.binding.mountTarget({ mountId: 'child', targetId: 'board', parentId: parent.id, getBounds: () => ({ x: 10, y: 10, width: 20, height: 20 }) })!;
        f.setAdmission({ status: 'allowed', effect: { ...effect.effect, actionId: '' } });
        const invalidCarry = source.begin()!;
        invalidCarry.move({ x: 20, y: 20 });
        expect(f.runtime.getSnapshot().admission).toMatchObject({ status: 'refused', reason: { code: 'plugin-drop-admission-invalid' } });
        await invalidCarry.release();
        expect(f.writes).toEqual([]);
        f.setAdmission({ status: 'allowed', effect: { ...effect.effect, actionId: 'plugin:acme.board/erase' } });
        const carry = source.begin()!;
        carry.move({ x: 20, y: 20 });
        expect(f.runtime.getSnapshot().targetId).toBe(child.id);
        expect(f.runtime.getSnapshot().admission?.status).toBe('refused');
        await carry.release();
        expect(f.writes).toEqual([]);
        f.setAdmission(effect);
        const retiredCarry = source.begin()!;
        retiredCarry.move({ x: 20, y: 20 });
        f.setCurrent(false);
        expect(await retiredCarry.release()).toBeNull();
        expect(f.writes).toEqual([]);
        f.binding.dispose();
        expect(f.runtime.getDestinations(source.id)).toEqual([]);
    });
});
