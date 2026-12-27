// @vitest-environment jsdom
import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { WorkbenchProvider } from '../hooks.js';
import { DatabaseConsole } from './DatabaseConsole.js';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import type { WorkbenchInstance } from '../workbench.js';
import { workbenchTargetKey } from '../workbench.js';
import { useWorkbenchMount } from './mount.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const engines = ['postgresql', 'mysql', 'sqlite'] as const;

it.each(engines.flatMap(engine => [
    { engine, caret: 'inside', failWatch: false }, { engine, caret: 'after terminator', failWatch: false },
]).concat([{ engine: 'postgresql', caret: 'inside', failWatch: true }]))(
    'runs the mounted $engine statement with the caret $caret (failed first watch: $failWatch)', async ({ engine, caret, failWatch }) => {
    const descriptor = { ...createDatabaseDescriptorV1Fixture(), engine };
    const snapshot = JSON.stringify({ descriptor, ownWriteRevision: 0, relationRevisions: [] });
    const digest = `sha256:${computeSha256HexDigest(snapshot)}`;
    const targetKey = workbenchTargetKey(descriptor.target);
    const scope = { kind: 'worktree' as const, accountId: 'account', installationId: 'installation', projectKey: 'project',
        workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/repo' } };
    let mounted: WorkbenchInstance | null = null;
    let watches = 0;
    function Probe({ context }: { context: RenderContext }) {
        mounted = useWorkbenchMount(context, { scope, descriptor }, { targetKey, mode: 'console', sort: [], columns: [],
            page: { rows: 50, offset: 0 }, fkTrail: [] }, { pageLocation: false });
        return null;
    }
    const fixture = await createPluginUiTestkit({
        identity: { instanceId: `console-${engine}`, mountNonce: `console-${engine}` },
        authorPlugin: { id: 'happier.database', version: '0.0.0' },
        surface: (context: RenderContext) => createElement(Probe, { context }),
        surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        handlers: {
            deviceState: () => ({ status: 'ready', value: null }), notify: () => {}, setUnsavedChanges: () => {},
            watchResource: async () => {
                if (++watches === 1 && failWatch) throw new Error('First watch failed');
                return { digest };
            },
            readResource: async () => ({ contentType: 'application/json', digest, bytes: new TextEncoder().encode(snapshot) }),
        },
    });
    try {
        if (!mounted) throw new Error('The workbench mount must be live');
        const instance: WorkbenchInstance = mounted;
        const console = instance.console(targetKey);
        const sql = "select ';' as first;\nselect 'second;value' as second;";
        await act(async () => console.setText(sql));
        const offset = caret === 'inside' ? sql.indexOf('second;value') : sql.length;
        console.setSelection({ start: offset, end: offset });
        const gesture = { signal: new AbortController().signal };
        if (failWatch) await expect(console.run().controller.prepare(gesture)).rejects.toThrow();
        const prepared = await console.run().controller.prepare(gesture);
        expect(watches).toBe(failWatch ? 2 : 1);
        expect(prepared?.input).toMatchObject({ operation: 'statement.run', mode: 'read', subscriptionId: expect.any(String),
            statement: { sql: "select 'second;value' as second", parameters: [] } });
    } finally { await fixture.dispose(); }
});

it.each(['write selection', 'read caret', 'explain in Write', 'partial selection'] as const)(
    'keeps values attached to draft statements for %s', async journey => {
    const descriptor = { ...createDatabaseDescriptorV1Fixture(), engine: 'postgresql', access: { canRead: true, canWrite: true } };
    const snapshot = JSON.stringify({ descriptor, ownWriteRevision: 0, relationRevisions: [] });
    const digest = `sha256:${computeSha256HexDigest(snapshot)}`;
    const targetKey = workbenchTargetKey(descriptor.target);
    const scope = { kind: 'worktree' as const, accountId: 'account', installationId: 'installation', projectKey: 'project',
        workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/repo' } };
    const mounted: { instance?: WorkbenchInstance } = {};
    const action = vi.fn<Parameters<typeof createPluginUiActionControlTestHost>[0]>(async () =>
        ({ ok: false, errorCode: 'aborted', error: 'Stopped' }));
    const control = createPluginUiActionControlTestHost(action);
    const fixture = await createPluginUiTestkit({
        identity: { instanceId: 'parameter-console', mountNonce: 'parameter-console' },
        authorPlugin: { id: 'happier.database', version: '0.0.0' },
        surface: defineUiSurface(context => {
            const instance = useWorkbenchMount(context, { scope, descriptor }, { targetKey, mode: 'console', sort: [], columns: [],
                page: { rows: 50, offset: 0 }, fkTrail: [] }, { pageLocation: false });
            if (!instance) return null;
            mounted.instance = instance;
            return <WorkbenchProvider instance={instance}><DatabaseConsole targetKey={targetKey} /></WorkbenchProvider>;
        }),
        surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        handlers: {
            deviceState: () => ({ status: 'ready', value: null }), notify: () => {}, setUnsavedChanges: () => {},
            watchResource: async () => ({ digest }),
            readResource: async () => ({ contentType: 'application/json', digest, bytes: new TextEncoder().encode(snapshot) }),
            actionControl: control.handler,
        },
    });
    try {
        if (!mounted.instance) throw new Error('Expected the mounted Console');
        const console = mounted.instance.console(targetKey);
        const writes = journey === 'write selection';
        const first = writes ? 'update items set note = $1 where id = 1' : 'select $1 as first';
        const second = writes ? 'update items set note = $1 where id = 2' : 'select $1 as second';
        const sql = `${first};
${second};`;
        const secondStart = first.length + 2;
        const fields = () => [...document.querySelectorAll<HTMLInputElement>('input[aria-label="Value of $1"]')];
        const shown = () => fields().map(field => field.value);
        const type = (index: number, value: string) => act(async () => {
            const field = fields()[index];
            if (!field) throw new Error(`Expected parameter field ${index}`);
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const select = (start: number, end = start) => act(async () => console.setSelection({ start, end }));
        const operand = (sql: string, value: string) => ({ sql, parameters: [{ type: 'text', value }] });

        await act(async () => {
            await console.setText(sql);
            console.setMode(journey === 'read caret' ? 'read' : 'write');
        });
        await type(0, 'alpha');
        if (journey === 'read caret') {
            await act(async () => control.press('Run'));
            expect(action.mock.lastCall?.[0].input).toMatchObject({ statement: operand(first, 'alpha') });
            await select(secondStart);
            expect.soft(shown()).toEqual(['']);
            await type(0, 'beta');
            await act(async () => control.press('Run'));
            expect(action.mock.lastCall?.[0].input).toMatchObject({ statement: operand(second, 'beta') });
            await select(0);
            expect(shown()).toEqual(['alpha']);
            return;
        }
        await type(1, 'beta');
        if (journey === 'explain in Write') {
            await select(secondStart);
            await act(async () => control.press('Explain'));
            expect(action.mock.lastCall?.[0].input).toMatchObject({ statement: operand(second, 'beta') });
            await select(secondStart, secondStart + second.length);
            await act(async () => control.press('Explain'));
            expect(action.mock.lastCall?.[0].input).toMatchObject({ statement: operand(second, 'beta') });
            return;
        }
        const selected = journey === 'partial selection' ? 'select $1' : second;
        await select(secondStart, secondStart + selected.length);
        expect.soft(shown()).toEqual(['beta']);
        await act(async () => control.press('Run'));
        expect.soft(action.mock.lastCall?.[0].input).toMatchObject({ statements: [operand(selected, 'beta')] });
        await type(0, 'gamma');
        await select(0);
        expect(shown()).toEqual(['alpha', 'gamma']);
    } finally { await fixture.dispose(); }
});
