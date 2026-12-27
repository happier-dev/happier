import { describe, expect, it } from 'vitest';
import { EntityDragItemV1Schema, EntityDropEffectV1Schema, entityDragKindV1, isEntityDragKindV1 } from './entityDragDrop.js';

const scope = { serverId: 'home-a', accountId: 'account-a' };
describe('transient entity identity', () => {
    it('carries repository directories and workflow definitions with identity only', () => {
        for (const item of [
            { kind: 'repository-file', scope, machineId: 'machine', path: '/workspace/src', entryKind: 'directory' },
            { kind: 'workflow', scope, workflowId: 'review' },
        ]) {
            expect(EntityDragItemV1Schema.safeParse(item).success).toBe(true);
            expect(EntityDragItemV1Schema.safeParse({ ...item, body: 'private content' }).success).toBe(false);
        }
        expect(isEntityDragKindV1('workflow')).toBe(true);
        expect(EntityDragItemV1Schema.safeParse({ kind: 'workflow', scope, workflowId: '' }).success).toBe(false);
        expect(EntityDragItemV1Schema.safeParse({ kind: 'repository-file', scope, machineId: 'machine', path: '/src', entryKind: 'link' }).success).toBe(false);
    });
    it('carries a file path exactly as it is spelled', () => {
        const file = (path: string) => ({ kind: 'repository-file', scope, machineId: 'machine', path, entryKind: 'file' });
        expect(EntityDragItemV1Schema.parse(file('/repo/notes '))).toEqual(file('/repo/notes '));
        expect(EntityDragItemV1Schema.safeParse(file('  ')).success).toBe(false);
    });
    it('carries layout groups only in the supported Account-scoped group hosts', () => {
        const group = { kind: 'widget-layout-group', scope, ref: { surface: { ...scope, owner: { kind: 'home' } }, instanceId: 'group' } };
        expect(EntityDragItemV1Schema.safeParse(group).success).toBe(true);
        expect(isEntityDragKindV1('widget-layout-group')).toBe(true);
        expect(EntityDragItemV1Schema.safeParse({ ...group, ref: { ...group.ref, surface: { ...group.ref.surface, accountId: 'other' } } }).success).toBe(false);
        for (const owner of [{ kind: 'workBoard', boardId: 'board' }, { kind: 'sessionBoard', sessionId: 'session' }, { kind: 'companion', sessionId: 'session' }]) {
            expect(EntityDragItemV1Schema.safeParse({ ...group, ref: { ...group.ref, surface: { ...group.ref.surface, owner } } }).success).toBe(false);
        }
    });
    it('carries library Artifacts and folders in the same admitted Account scope with identity only', () => {
        for (const item of [
            { kind: 'artifact', scope, artifactId: 'shared-document' },
            { kind: 'artifact-folder', scope, folderId: 'personal-research' },
        ]) {
            expect(EntityDragItemV1Schema.safeParse(item).success).toBe(true);
            expect(isEntityDragKindV1(item.kind)).toBe(true);
            expect(EntityDragItemV1Schema.safeParse({ ...item, header: { folderId: 'owner-private' } }).success).toBe(false);
            expect(EntityDragItemV1Schema.safeParse({ ...item, scope: { ...scope, grant: 'writer' } }).success).toBe(false);
        }
        expect(EntityDragItemV1Schema.safeParse({ kind: 'artifact', scope, artifactId: '' }).success).toBe(false);
        expect(EntityDragItemV1Schema.safeParse({ kind: 'artifact-folder', scope, folderId: '' }).success).toBe(false);
    });
    it('carries a saved space within its own entity list', () => {
        const item = { kind: 'collection-space', scope, entityKind: 'workflow', spaceId: 'all-workflows' };
        expect(EntityDragItemV1Schema.safeParse(item).success).toBe(true);
        expect(isEntityDragKindV1('collection-space')).toBe(true);
        expect(EntityDragItemV1Schema.safeParse({ ...item, entityKind: 'board' }).success).toBe(false);
        expect(EntityDragItemV1Schema.safeParse({ ...item, spaceId: '' }).success).toBe(false);
    });
    it('isolates navigation placement carries by surface and item instead of accepting them as destinations', () => {
        const item = { kind: 'navigation-item', scope, surfaceId: 'appRail', itemId: 'plugin:example:review' };
        expect(EntityDragItemV1Schema.safeParse(item).success).toBe(true);
        expect(isEntityDragKindV1('navigation-item')).toBe(true);
        expect(EntityDragItemV1Schema.safeParse({ ...item, href: '/settings' }).success).toBe(false);
        expect(EntityDragItemV1Schema.safeParse({ ...item, itemId: '' }).success).toBe(false);
    });
    it('carries a workflow block only as its own draft and block identity', () => {
        const item = { kind: 'workflow-block', scope, draftId: 'draft-1', blockId: 'fetch' };
        expect(EntityDragItemV1Schema.safeParse(item).success).toBe(true);
        expect(isEntityDragKindV1('workflow-block')).toBe(true);
        expect(EntityDragItemV1Schema.safeParse({ ...item, block: { kind: 'step' } }).success).toBe(false);
        expect(EntityDragItemV1Schema.safeParse({ ...item, draftId: '' }).success).toBe(false);
        expect(EntityDragItemV1Schema.safeParse({ ...item, blockId: '' }).success).toBe(false);
    });
    it('admits declared bounded drop marks while rejecting arbitrary glyphs', () => {
        const effect = { actionId: 'example.link', input: {}, preview: { verb: 'Link', target: 'Release', glyph: 'copy' } };
        expect(EntityDropEffectV1Schema.safeParse(effect).success).toBe(true);
        expect(EntityDropEffectV1Schema.safeParse({ ...effect, preview: { ...effect.preview, glyph: 'anything' } }).success).toBe(false);
    });
    it('recognizes actual Board/session kinds through the same grammar without accepting widget or raw plugin kinds', () => {
        expect(isEntityDragKindV1('work-board-item')).toBe(true);
        expect(isEntityDragKindV1('session')).toBe(true);
        expect(isEntityDragKindV1('widget')).toBe(false);
        expect(isEntityDragKindV1('plugin')).toBe(false);
        expect(isEntityDragKindV1('plugin:example.entities/pull-request')).toBe(true);
    });
    it('keeps the Board placement Account separate from the qualified referenced Home', () => {
        const item = { kind: 'work-board-item', scope, boardId: 'board-a',
            item: { kind: 'machine', qualifiedId: { serverId: 'home-b', id: 'machine-a' } } };
        expect(EntityDragItemV1Schema.safeParse(item).success).toBe(true);
        expect(EntityDragItemV1Schema.safeParse({ ...item, item: { kind: 'widget', qualifiedId: item.item.qualifiedId } }).success).toBe(false);
    });
    it('carries a WorkBoard widget placement as its Board and instance in the carried Account, nothing more', () => {
        const widget = { kind: 'work-board-widget', scope, boardId: 'board-a', instanceId: 'copy-1' };
        expect(isEntityDragKindV1('work-board-widget')).toBe(true);
        expect(entityDragKindV1(EntityDragItemV1Schema.parse(widget))).toBe('work-board-widget');
        expect(EntityDragItemV1Schema.safeParse({ ...widget, surface: { serverId: 'home-b', accountId: 'other' } }).success).toBe(false);
        expect(EntityDragItemV1Schema.safeParse({ ...widget, instanceId: '' }).success).toBe(false);
    });
    it('rejects raw Session ids, conflicting Home addresses and unexpected authority or transport fields', () => {
        const session = { kind: 'session', scope, address: { serverId: 'home-a', sessionId: 'same-id' } };
        expect(EntityDragItemV1Schema.safeParse(session).success).toBe(true);
        expect(EntityDragItemV1Schema.safeParse({ kind: 'session', sessionId: 'same-id' }).success).toBe(false);
        expect(EntityDragItemV1Schema.safeParse({ ...session, address: { serverId: 'home-b', sessionId: 'same-id' } }).success).toBe(false);
        expect(EntityDragItemV1Schema.safeParse({ ...session, bearerToken: 'secret' }).success).toBe(false);
        expect(EntityDragItemV1Schema.safeParse({ ...session, scope: { ...scope, grant: 'input' } }).success).toBe(false);
    });
    it('carries only current Project/plugin-area widget references qualified to the carried Account', () => {
        for (const owner of [{ kind: 'project', projectId: 'source-a' }, { kind: 'pluginArea', pluginId: 'example', pageId: 'overview', area: 'pinned' }]) {
            const item = { kind: 'widget-area-instance', scope, ref: { surface: { ...scope, owner }, instanceId: 'copy' } };
            expect(EntityDragItemV1Schema.safeParse(item).success).toBe(true);
            expect(EntityDragItemV1Schema.safeParse({ ...item, ref: { ...item.ref, surface: { ...item.ref.surface, accountId: 'another' } } }).success).toBe(false);
            expect(EntityDragItemV1Schema.safeParse({ ...item, ref: { ...item.ref, surface: { ...item.ref.surface, serverId: 'another' } } }).success).toBe(false);
            expect(EntityDragItemV1Schema.safeParse({ ...item, ref: { ...item.ref, authority: 'editor' } }).success).toBe(false);
        }
        expect(EntityDragItemV1Schema.safeParse({ kind: 'widget-area-instance', scope,
            ref: { surface: { ...scope, owner: { kind: 'home' } }, instanceId: 'copy' } }).success).toBe(false);
    });
    it('qualifies contributed kinds and rejects executable or OS bytes in JSON references/effects', () => {
        const plugin = { kind: 'plugin', scope, contribution: { pluginId: 'example.entities', localId: 'pull-request' }, reference: { repositoryId: 'repo', number: 4 } };
        const parsed = EntityDragItemV1Schema.parse(plugin);
        expect(entityDragKindV1(parsed)).toBe('plugin:example.entities/pull-request');
        expect(EntityDragItemV1Schema.safeParse({ ...plugin, reference: { run: () => {} } }).success).toBe(false);
        expect(EntityDragItemV1Schema.safeParse({ ...plugin, reference: new Uint8Array([1]) }).success).toBe(false);
        expect(EntityDropEffectV1Schema.safeParse({ actionId: 'session.reports_to.set', input: { callback: () => {} }, preview: { verb: 'Put under', target: 'Lead' } }).success).toBe(false);
    });
});
