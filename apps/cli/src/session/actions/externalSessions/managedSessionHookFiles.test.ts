import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createManagedSessionHookControl } from './pluginSessionHookManagementHost';
import { createManagedSessionHookFileOperations } from './managedSessionHookFiles';

it('toggles only a reported vendor definition in the selected Session file scopes', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'happier-managed-hooks-'));
    const path = join(workspace, 'hooks.json');
    const editable = { hooks: [{ name: 'review', event: 'Stop', command: 'secret-command' }], other: { retained: true } };
    const locked = join(workspace, 'managed');
    try {
        await mkdir(locked);
        await writeFile(path, JSON.stringify(editable));
        await writeFile(join(locked, 'rules.json'), JSON.stringify({ hooks: [{ name: 'managed', event: 'Stop' }] }));
        const operations = createManagedSessionHookFileOperations({
            launchScope: { cwd: workspace, env: {} },
            definition: {
                locations: () => [
                    { kind: 'file', path, scope: 'workspace' },
                    { kind: 'directory', path: locked, scope: 'managed' },
                    { kind: 'file', path: join(workspace, 'absent.json'), scope: 'user' },
                ],
                readDocument(document) {
                    if (typeof document !== 'object' || document === null || Array.isArray(document) || !Array.isArray(document.hooks)) return null;
                    return document.hooks.flatMap((hook, index) => {
                        if (typeof hook !== 'object' || hook === null || Array.isArray(hook)
                            || typeof hook.name !== 'string' || typeof hook.event !== 'string') return [];
                        return [{ key: index.toString(), name: hook.name, event: hook.event, definition: hook }];
                    });
                },
            },
        });
        const control = createManagedSessionHookControl({ sessionId: 'live', operations });
        const inventory = await control({ operation: 'list' });
        expect(inventory).toMatchObject({ ok: true, sessionId: 'live', hooks: [
            { name: 'review', scope: 'workspace', enabled: true },
            { name: 'managed', scope: 'managed', enabled: true, policyReadOnly: true },
        ] });
        expect(JSON.stringify(inventory)).not.toContain('secret-command');
        if (!inventory.ok || inventory.operation !== 'list') throw new Error('Hooks inventory unavailable');
        const [review, managed] = inventory.hooks;
        expect(review).toBeDefined();
        expect(managed).toBeDefined();
        await expect(control({ operation: 'set_enabled', hookId: 'unlisted-hook', enabled: false }))
            .resolves.toMatchObject({ ok: false, diagnostic: { code: 'hook_not_found' } });
        await expect(control({ operation: 'set_enabled', hookId: managed!.id, enabled: false }))
            .resolves.toMatchObject({ ok: false, diagnostic: { code: 'permission_denied' } });
        await expect(control({ operation: 'set_enabled', hookId: review!.id, enabled: false }))
            .resolves.toMatchObject({ ok: true, restartRequired: true });
        expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ ...editable, hooks: [{ ...editable.hooks[0], enabled: false }] });
        await expect(control({ operation: 'list' })).resolves.toMatchObject({ ok: true, hooks: [
            { id: review!.id, enabled: false },
            { id: managed!.id, enabled: true },
        ] });
    } finally { await rm(workspace, { recursive: true, force: true }); }
});
