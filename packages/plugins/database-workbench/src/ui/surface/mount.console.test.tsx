// @vitest-environment jsdom
import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { WorkbenchProvider } from '../hooks.js';
import { DatabaseConsole } from './DatabaseConsole.js';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiActionControlExecution, RenderContext } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import type { WorkbenchInstance } from '../workbench.js';
import { workbenchTargetKey } from '../workbench.js';
import { useWorkbenchMount } from './mount.js';
import { createDeferred } from '../../../../../../apps/cli/src/testkit/async/deferred.js';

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

it.each([
    'write selection', 'read caret', 'explain in Write', 'partial selection',
    'swap statements', 'swap statements and spacing', 'insert a statement', 'edit in place', 'finish an open quote',
] as const)(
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
        const writes = journey !== 'read caret' && journey !== 'explain in Write' && journey !== 'partial selection';
        const first = writes ? 'update items set note = $1 where id = 1' : 'select $1 as first';
        const second = writes ? 'update items set note = $1 where id = 2' : 'select $1 as second';
        const spacing = journey === 'swap statements and spacing' ? ' ' : '';
        const sql = `${first}${spacing};
${second};`;
        const secondStart = first.length + 2;
        const fields = () => [...document.querySelectorAll<HTMLInputElement>('input[aria-label^="Value of $1"]')];
        const shown = () => fields().map(field => field.value);
        const named = () => fields().map(field => field.getAttribute('aria-label'));
        const leads = () => document.body.textContent!.split('sent separately from the statement').length - 1;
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
        // Each of several statements heads its own values; a single one reads as it always did.
        expect(leads()).toBe(1);
        if (writes) {
            expect(named()).toEqual(['Value of $1 · Line 1', 'Value of $1 · Line 2']);
            expect(document.body.textContent).toContain(`Line 2${second}`);
        } else expect(named().at(0)).toBe(journey === 'read caret' ? 'Value of $1' : 'Value of $1 · Line 1');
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
        const swaps = journey === 'swap statements' || journey === 'swap statements and spacing';
        if (swaps || journey === 'insert a statement'
            || journey === 'edit in place' || journey === 'finish an open quote') {
            const edit = (value: string) => act(async () => console.setEditorText(value));
            const changed = first.replace('id = 1', 'id = 3');
            const inserted = first.replace('id = 1', 'id = 4');
            const ordered = swaps ? [`${second}${spacing}`, first]
                : journey === 'edit in place' ? [changed, second]
                    : journey === 'insert a statement' ? [inserted, first, second] : [first, second];
            const next = ordered.join(';\n') + ';';
            if (journey === 'finish an open quote') {
                await edit(`${first};\n${second} and note <> '`);
            }
            await edit(next);
            if (journey === 'insert a statement') {
                expect.soft(shown()).toEqual(['', 'alpha', 'beta']);
                expect.soft(named().at(-1)).toBe('Value of $1 · Line 3');
                await select(inserted.length + 2, next.length);
            }
            await act(async () => control.press('Run'));
            const expected = swaps ? [operand(`${second}${spacing}`, 'beta'), operand(first, 'alpha')]
                : [operand(ordered.at(-2)!, 'alpha'), operand(second, 'beta')];
            expect(action.mock.lastCall?.[0].input).toMatchObject({ statements: expected });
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

it.each(['engine error', 'unknown outcome'] as const)('shows a detached write %s without marking or retrying the saved SQL', async scenario => {
    const connectionRef = { ownerAccountId: 'owner', connectionId: 'connection' };
    const descriptor = { ...createDatabaseDescriptorV1Fixture(),
        target: { kind: 'connection' as const, ...connectionRef }, access: { canRead: true, canWrite: true } };
    const snapshot = JSON.stringify({ descriptor, ownWriteRevision: 0, relationRevisions: [] });
    const digest = `sha256:${computeSha256HexDigest(snapshot)}`;
    const targetKey = workbenchTargetKey(descriptor.target);
    const scope = { kind: 'catalog' as const };
    const mounted: { instance?: WorkbenchInstance } = {};
    const entered = createDeferred<void>();
    const settled = createDeferred<PluginUiActionControlExecution>();
    const action = vi.fn<Parameters<typeof createPluginUiActionControlTestHost>[0]>(async () => {
        entered.resolve();
        return settled.promise;
    });
    const control = createPluginUiActionControlTestHost(action);
    const fixture = await createPluginUiTestkit({
        identity: { instanceId: 'detached-write-console', mountNonce: 'detached-write-console' },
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
        const sql = 'select check_items()';
        await act(async () => {
            await console.setText(sql);
            console.setMode('write');
        });
        let running: Promise<void> | undefined;
        await act(async () => {
            running = control.press('Run');
            await Promise.race([entered.promise, running]);
        });
        expect(action.mock.lastCall?.[0].input).toMatchObject({ mode: 'write', statements: [{ sql }] });
        // Use the same SQL in B to catch diagnostics attached by SQL equality alone.
        await act(async () => console.openSaved({ ...connectionRef, queryId: 'saved', rowId: 'saved:1', revision: 1,
            label: 'Saved', sql, connectionRef, parameters: [], visibility: 'private', contentDigest: 'a'.repeat(64),
            status: 'verified', access: 'owner' }));
        expect(await fixture.getByRole('button', { name: 'Stop' })).toBeTruthy();

        await act(async () => {
            settled.resolve(scenario === 'engine error'
                ? { ok: true, result: { ok: false, status: 'failed', code: 'database_engine_error',
                    cause: { source: 'engine', code: '23514', message: 'Check constraint failed', position: 8 } } }
                : { ok: false, errorCode: 'action_outcome_unknown', error: 'The Machine lost the receipt.', effectAttempted: true });
            await running;
        });
        // Nothing of the Console's write stands under the saved query's name; it waits in the Console.
        for (const failure of ['Check constraint failed',
            'Workbench could not confirm the result, so check what changed in the database before trying again.']) {
            expect(await fixture.queryByText(failure)).toBeUndefined();
        }
        await act(async () => console.closeSaved());
        if (scenario === 'engine error') {
            expect(await fixture.getByText('Check constraint failed')).toBeTruthy();
            expect(await fixture.queryByText('Line 1: Check constraint failed')).toBeUndefined();
            await fixture.press(await fixture.getByRole('button', { name: 'Details' }));
            expect(await fixture.getByText('The transaction did not commit.')).toBeTruthy();
        } else {
            expect(await fixture.getByText('Workbench could not confirm the result, so check what changed in the database before trying again.')).toBeTruthy();
        }
        expect(await fixture.queryByRole('button', { name: 'Retry' })).toBeUndefined();
        expect(await fixture.queryByRole('button', { name: 'Try again' })).toBeUndefined();
        expect(action).toHaveBeenCalledTimes(1);
    } finally { await fixture.dispose(); }
});
