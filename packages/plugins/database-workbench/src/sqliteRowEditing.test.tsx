// @vitest-environment jsdom

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { DatabaseOperationInputV1Schema, type DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { openSqliteConnection } from './sqlite.js';
import { renderSurface } from './ui/surface/WorkbenchPage.js';

(
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type SqliteWorkbench = Readonly<{
    page: PluginUiTestkit;
    control: ReturnType<typeof createPluginUiActionControlTestHost>;
    connection: Awaited<ReturnType<typeof openSqliteConnection>>;
    target: Extract<DatabaseDescriptorV1['target'], { kind: 'worktree' }>;
}>;

async function withSqliteWorkbench(sql: string, run: (fixture: SqliteWorkbench) => Promise<void>) {
    const descriptor = createDatabaseDescriptorV1Fixture();
    if (descriptor.target.kind !== 'worktree') throw new Error('Expected a worktree database fixture');
    const { source: _source, ...scope } = descriptor.target;
    const directory = await mkdtemp(join(tmpdir(), 'happier-workbench-row-edit-'));
    const path = join(directory, 'mixed.sqlite');
    const seed = openSqliteDatabaseSync(path);
    try {
        seed.exec(sql);
    } finally { seed.close(); }

    const target = { ...scope, source: { kind: 'sqlite_file', path: 'mixed.sqlite' } } as const;
    const writable: DatabaseDescriptorV1 = { ...descriptor, engine: 'sqlite', target,
        label: 'mixed.sqlite', access: { canRead: true, canWrite: true } };
    const resource = JSON.stringify({ descriptor: writable, ownWriteRevision: 0, relationRevisions: [] });
    const digest = `sha256:${computeSha256HexDigest(resource)}`;
    const connection = await openSqliteConnection(path, { readOnly: false });
    try {
        const execute = async (input: unknown) =>
            projectNativeJsonValueForTransport(await connection.execute(DatabaseOperationInputV1Schema.parse(input)));
        const control = createPluginUiActionControlTestHost(async ({ input }) => ({ ok: true, result: await execute(input) }));
        const page = await createPluginUiTestkit({
            identity: { instanceId: 'mixed-sqlite-row', mountNonce: 'mixed-sqlite-row' },
            authorPlugin: { id: 'happier.database', version: '0.0.0' },
            surface: renderSurface,
            launchInput: projectNativeJsonValueForTransport({ scope, descriptor: writable }),
            subPath: 'data/main/mixed',
            surfaceContext: createSurfaceContextFixture({ mount: { kind: 'destination', destination: {
                pluginId: 'happier.database', localId: 'database-workbench',
            }, container: 'appPage' }, target: { kind: 'app' } }),
            adapter: createPluginUiRnwSemanticSurfaceAdapter({ detailsPane: { available: true }, overlays: true }),
            handlers: {
                executeAction: ({ input }) => execute(input),
                actionControl: control.handler,
                readResource: async () => ({ contentType: 'application/json', digest, bytes: new TextEncoder().encode(resource) }),
                watchResource: async () => ({ digest }),
                deviceState: () => ({ status: 'ready', value: null }),
                notify: () => {},
                setUnsavedChanges: async () => {},
            },
        });
        try {
            await run({ page, control, connection, target });
        } finally { await page.dispose(); }
    } finally {
        await connection.close();
        await rm(directory, { recursive: true, force: true });
    }
}

function rowField(name: string) {
    const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`input[aria-label="${name}"], textarea[aria-label="${name}"]`);
    if (!field) throw new Error(`Missing row field ${name}`);
    return field;
}

async function editRowField(name: string, value: string) {
    const field = rowField(name);
    await act(async () => {
        field.focus();
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.blur();
    });
}

it('keeps SQLite BLOB values read only and preserves an untyped column’s numeric storage after Apply', async () => {
    await withSqliteWorkbench(`
        CREATE TABLE mixed (id INTEGER PRIMARY KEY, attachment TEXT, quantity, note TEXT);
        INSERT INTO mixed VALUES (17, x'00ff10', 5, 'before');
    `, async ({ page, control, connection, target }) => {
        await page.press(await page.findByRole('button', { name: '17' }));
        await page.findByRole('textbox', { name: 'quantity' });
        expect.soft(await page.queryByRole('textbox', { name: 'attachment' })).toBeUndefined();
        for (const [name, value] of [['quantity', '6'], ['note', 'after']]) {
            await editRowField(name, value);
        }
        await page.press(await page.findByRole('button', { name: 'Review' }));
        await act(async () => control.press('Apply 1 change'));
        await vi.waitFor(async () => expect(await page.queryByText('1 change applied')).toBeDefined());
        await expect(connection.execute({
            operation: 'rows.read', target, relation: { schema: 'main', name: 'mixed' },
            columns: ['attachment', 'quantity', 'note'], order: [], page: { rows: 1 },
        })).resolves.toMatchObject({ ok: true, result: { rows: [{ cells: [
            { type: 'binary', encoding: 'base64', value: 'AP8Q' },
            { type: 'integer', value: '6' },
            { type: 'text', value: 'after' },
        ] }] } });
    });
});

it('shows the native SQLite reason at the refused Review row and keeps the draft', async () => {
    await withSqliteWorkbench(`
        CREATE TABLE mixed (id INTEGER PRIMARY KEY, note TEXT);
        CREATE UNIQUE INDEX notes_key ON mixed (lower(note));
        INSERT INTO mixed VALUES (17, 'before'), (19, 'reserved');
    `, async ({ page, control, connection, target }) => {
        await page.press(await page.findByRole('button', { name: '17' }));
        await page.findByRole('textbox', { name: 'note' });
        await editRowField('note', 'reserved');
        await page.press(await page.findByRole('button', { name: 'Review' }));
        await act(async () => control.press('Apply 1 change'));
        const notice = 'The database refused a change (notes_key). Your changes are kept.';
        await vi.waitFor(() => expect(document.querySelector('[data-testid="database-workbench-review-row"]')?.textContent, 'defect 5 Review row').toContain(notice));
        await page.press(await page.findByRole('button', { name: 'Details' }));
        expect(document.body.textContent).toContain("UNIQUE constraint failed: index 'notes_key'");
        await expect(connection.execute({ operation: 'rows.read', target, relation: { schema: 'main', name: 'mixed' },
            columns: ['note'], order: [{ column: 'id', direction: 'asc' }], page: { rows: 10 } })).resolves.toMatchObject({
            ok: true, result: { rows: [{ cells: [{ type: 'text', value: 'before' }] }, { cells: [{ type: 'text', value: 'reserved' }] }] },
        });
    });
});

it('changes a JSON value in its row, keeping its exact numbers and refusing text that is not JSON', async () => {
    const stored = '{"plan":"free","seats":9007199254740993}';
    await withSqliteWorkbench(`
        CREATE TABLE mixed (id INTEGER PRIMARY KEY, profile JSON);
        INSERT INTO mixed VALUES (17, '${stored}');
    `, async ({ page, control, connection, target }) => {
        await page.press(await page.findByRole('button', { name: '17' }));
        await page.findByRole('textbox', { name: 'profile' });
        const readable = '{\n  "plan": "free",\n  "seats": 9007199254740993\n}';
        expect(rowField('profile').value).toBe(readable);
        await editRowField('profile', '{"plan":');
        await vi.waitFor(() => expect(document.body.textContent).toContain('Enter a valid JSON value'));
        expect(await page.queryByRole('button', { name: 'Review' })).toBeUndefined();
        // Leaving the text as it was shown changes nothing, however the database spaced it.
        await editRowField('profile', readable);
        expect(await page.queryByRole('button', { name: 'Review' })).toBeUndefined();
        await editRowField('profile', readable.replace('free', 'team'));
        await page.press(await page.findByRole('button', { name: 'Review' }));
        await act(async () => control.press('Apply 1 change'));
        await vi.waitFor(async () => expect(await page.queryByText('1 change applied')).toBeDefined());
        const read = await connection.execute({ operation: 'rows.read', target, relation: { schema: 'main', name: 'mixed' },
            columns: ['profile'], order: [], page: { rows: 1 } });
        expect(read).toMatchObject({ ok: true, result: { rows: [{ cells: [{ type: 'json', value: readable.replace('free', 'team') }] }] } });
    });
});

it('closes the row it no longer shows when sorting moves that row to another page', async () => {
    await withSqliteWorkbench(`
        CREATE TABLE mixed (id INTEGER PRIMARY KEY, note TEXT);
        WITH RECURSIVE n(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM n WHERE id < 60)
        INSERT INTO mixed SELECT id, printf('note %03d', 100 - id) FROM n;
    `, async ({ page }) => {
        await page.press(await page.findByRole('button', { name: '3' }));
        await page.findByRole('textbox', { name: 'note' });
        await page.press(await page.findByRole('button', { name: 'note' }));
        await vi.waitFor(() => expect(document.body.textContent).toContain('note 040'));
        await vi.waitFor(() => expect(document.querySelector('[aria-label="Close details"]')).toBeNull());
        expect(document.body.textContent).not.toContain('"column":"id"');
    });
});
