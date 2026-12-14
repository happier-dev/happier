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
import { createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { openSqliteConnection } from './sqlite.js';
import { renderSurface } from './ui/surface/WorkbenchPage.js';

(
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it('keeps SQLite BLOB values read only and preserves an untyped column’s numeric storage after Apply', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-workbench-row-edit-'));
    const path = join(directory, 'mixed.sqlite');
    const seed = openSqliteDatabaseSync(path);
    try {
        seed.exec(`
            CREATE TABLE mixed (id INTEGER PRIMARY KEY, attachment TEXT, quantity, note TEXT);
            INSERT INTO mixed VALUES (17, x'00ff10', 5, 'before');
        `);
    } finally { seed.close(); }

    const descriptor = createDatabaseDescriptorV1Fixture();
    if (descriptor.target.kind !== 'worktree') throw new Error('Expected a worktree database fixture');
    const { source: _source, ...scope } = descriptor.target;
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
            await page.press(await page.findByRole('button', { name: '17' }));
            await page.findByRole('textbox', { name: 'quantity' });
            expect.soft(await page.queryByRole('textbox', { name: 'attachment' })).toBeUndefined();

            for (const [name, value] of [['quantity', '6'], ['note', 'after']]) {
                const field = document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`);
                if (!field) throw new Error(`Missing row field ${name}`);
                await act(async () => {
                    field.focus();
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
                    field.dispatchEvent(new Event('input', { bubbles: true }));
                    field.blur();
                });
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
        } finally { await page.dispose(); }
    } finally {
        await connection.close();
        await rm(directory, { recursive: true, force: true });
    }
});
