import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createLanguageServerHost } from './languageServerHost';
import type { LanguageServerDefinition } from './languageServerDefinitions';
import { createServerSession } from './serverSession';
import { createSourceLanguageServerCommands, createSourceLanguageServerProtocolOpener } from './sourceProtocol';

const definition: LanguageServerDefinition = {
    id: 'fixture/languageServers/typescript', pluginId: 'example.fixture', manifestPath: '/fixture/plugin.json', title: 'Fixture',
    executable: { kind: 'managedDependency', id: 'example.fixture/typescript-native' }, args: ['--stdio'], languageIds: { typescript: 'typescript' },
    initializationOptions: { disablePushDiagnostics: true },
};

describe('language servers in a workspace target', () => {
    it.each([
        { task: 'server', equal: false }, { task: 'server', equal: true },
        { task: 'checker', equal: false }, { task: 'checker', equal: true },
    ])('uses the declared target command for the $task (equal roots: $equal)', async ({ task, equal }) => {
        await withTempDir('happier-lsp-commands-', async base => {
            const targetRoot = join(base, 'target');
            const root = equal ? targetRoot : join(base, 'controller');
            await mkdir(targetRoot);
            await writeFile(join(targetRoot, 'a.ts'), 'const value = 1;');
            const contribution = { provenance: 'external', source: { kind: 'path' }, pluginId: 'example.fixture',
                manifestPath: join(base, 'plugin.json') } as const;
            const registry = createResolvedContributionRegistry({
                managedDependencies: [
                    { ...contribution, definition: { id: 'editor-entry', title: 'Editor', executable: 'fixture-language-server', sources: [{ kind: 'managedJavaScriptPackage', installId: 'dep.fixture-editor', packageName: 'fixture-editor', version: '1.0.0' }] } },
                    { ...contribution, definition: { id: 'check-entry', title: 'Check', executable: 'fixture-checker', sources: [{ kind: 'managedJavaScriptPackage', installId: 'dep.fixture-checker', packageName: 'fixture-checker', version: '1.0.0' }] } },
                ],
                systemTools: [{ ...contribution, definition: { id: 'fixture-language-server', title: 'Editor',
                    executableNames: ['fixture-language-server'] } }],
                languageServers: [{ ...contribution, identity: { pluginId: 'example.fixture', localId: 'editor' },
                    definition: { id: 'editor', title: 'Editor', args: ['--stdio'], languageIds: { typescript: 'typescript' },
                        executable: task === 'server' ? { kind: 'managedDependency', id: { pluginId: 'example.fixture', localId: 'editor-entry' } }
                            : { kind: 'systemTool', id: 'fixture-language-server' },
                        projectCheck: { executable: { kind: 'managedDependency', id: 'check-entry' }, args: [],
                            projectFile: 'tsconfig.json', output: { kind: 'typescript' } } } }],
            });
            const log = join(base, 'messages.jsonl');
            let installed = true;
            const target: WorkspaceSource = { ...localWorkspaceSource, kind: 'target', id: 'target:commands',
                rootPath: root,
                commandPaths: { toCommandPath: path => resolve(targetRoot, path.slice(root.length + 1)),
                    fromCommandPath: path => resolve(root, path.slice(targetRoot.length + 1)) },
                open: (path, options) => localWorkspaceSource.open(resolve(targetRoot, path.slice(root.length + 1)), options),
                resolveExecutable: command => installed && ['fixture-language-server', 'fixture-checker'].includes(command)
                    ? join(targetRoot, command) : null,
                spawn: ({ command, cwd }) => {
                    expect(cwd).toBe(root);
                    return localWorkspaceSource.spawn({ command: process.execPath, cwd: targetRoot,
                        args: command === join(targetRoot, 'fixture-language-server')
                            ? [resolve('src/lsp/__fixtures__/languageServer.cjs'), log, '{}']
                            : [resolve('src/lsp/__fixtures__/projectCheck.cjs'), 'diagnostics', join(base, 'started')] });
                },
            };
            await runWithWorkspaceSource(target, async () => {
                const host = createLanguageServerHost({ readCurrentContributionRegistry: () => registry });
                try {
                    const open = () => host.sync({ rootPath: root,
                        op: { op: 'open', path: 'a.ts', languageId: 'typescript', version: 1, text: 'const value = 1;', unsaved: false } });
                    expect(await open()).toMatchObject({ status: 'ok', servers: [{ state: 'ready' }] });
                    if (task === 'checker') expect(await host.query({ rootPath: root, path: 'a.ts', kind: 'diagnostics', scope: 'project' }))
                        .toMatchObject({ status: 'ok', diagnostics: [
                            { path: 'src/a(b).ts', code: 'TS2322' }, { path: 'tsconfig.json', code: 'TS18003' },
                        ] });
                    installed = false;
                    await host.restart({ rootPath: root });
                    expect(await open()).toMatchObject({ status: 'ok', servers: [{ reason: 'server_missing' }] });
                } finally { await host.dispose(); }
            });
        });
    });
    it.runIf(process.platform === 'linux' && process.arch === 'x64')('checks nested and root TypeScript configs on the target workspace', async () => {
        await withTempDir('happier-lsp-target-project-', async base => {
            const root = join(base, 'controller');
            const targetRoot = join(base, 'target');
            const targetPath = (path: string) => resolve(targetRoot, relative(root, path));
            const activePath = 'packages/example/src/active.ts';
            const source = 'export const value: number = "wrong";';
            await mkdir(join(targetRoot, 'packages/example/src'), { recursive: true });
            await writeFile(join(targetRoot, activePath), source);
            await writeFile(join(targetRoot, 'packages/example/tsconfig.json'), JSON.stringify({ files: ['src/active.ts'] }));
            await writeFile(join(targetRoot, 'root.ts'), source);
            const contribution = { provenance: 'external', source: { kind: 'path' }, pluginId: 'example.fixture',
                manifestPath: join(base, 'plugin.json') } as const;
            const registry = createResolvedContributionRegistry({
                systemTools: [
                    { ...contribution, definition: { id: 'fixture-server', title: 'Editor', executableNames: ['fixture-server'] } },
                    { ...contribution, definition: { id: 'fixture-checker', title: 'Checker', executableNames: ['fixture-checker'] } },
                ],
                languageServers: [{ ...contribution, identity: { pluginId: 'example.fixture', localId: 'editor' },
                    definition: { id: 'editor', title: 'Editor', args: [], languageIds: { typescript: 'typescript' },
                        executable: { kind: 'systemTool', id: 'fixture-server' },
                        projectCheck: { executable: { kind: 'systemTool', id: 'fixture-checker' },
                            args: ['--noEmit', '--pretty', 'false', '--incremental', 'false', '-p', 'tsconfig.json'],
                            projectFile: 'tsconfig.json', output: { kind: 'typescript' } } } }],
            });
            const log = join(base, 'messages.jsonl');
            const target: WorkspaceSource = { ...localWorkspaceSource, kind: 'target', id: 'target:project',
                rootPath: root,
                commandPaths: { toCommandPath: targetPath, fromCommandPath: path => resolve(root, relative(targetRoot, path)) },
                open: (path, options) => localWorkspaceSource.open(targetPath(path), options),
                readFile: path => localWorkspaceSource.readFile(targetPath(path)),
                stat: path => localWorkspaceSource.stat(targetPath(path)),
                resolveExecutable: name => join(targetRoot, name),
                spawn: ({ command, args, cwd }) => command === join(targetRoot, 'fixture-server')
                    ? localWorkspaceSource.spawn({ command: process.execPath, cwd: targetPath(cwd ?? root),
                        args: [resolve('src/lsp/__fixtures__/languageServer.cjs'), log, '{}'] })
                    : localWorkspaceSource.spawn({ command: resolve('../../node_modules/@typescript/typescript-linux-x64/lib/tsc'),
                        args, cwd: targetPath(cwd ?? root) }),
            };
            await runWithWorkspaceSource(target, async () => {
                const host = createLanguageServerHost({ readCurrentContributionRegistry: () => registry });
                try {
                    const open = await host.sync({ rootPath: root,
                        op: { op: 'open', path: 'root.ts', languageId: 'typescript', version: 1, text: source, unsaved: false } });
                    expect(open).toMatchObject({ status: 'ok', servers: [{ state: 'ready' }] });
                    const query = () => host.query({ rootPath: root, path: activePath, kind: 'diagnostics', scope: 'project' });
                    const nested = await query();
                    await writeFile(join(targetRoot, 'tsconfig.json'), JSON.stringify({ files: ['root.ts'] }));
                    expect(await query()).toMatchObject({ status: 'ok', diagnostics: [{ path: 'root.ts', code: 'TS2322' }] });
                    expect(nested).toMatchObject({ status: 'ok', diagnostics: [{ path: activePath, code: 'TS2322' }] });
                    const messages = await readFile(log, 'utf8');
                    expect(messages.match(/"method":"initialize"/g)).toHaveLength(1);
                } finally { await host.dispose(); }
            });
        });
    });

    it.each([false, true])('uses target protocol addresses with equal roots: %s', async equal => {
        await withTempDir('happier-lsp-addresses-', async base => {
            const targetRoot = join(base, 'target');
            const root = equal ? targetRoot : join(base, 'controller');
            await mkdir(targetRoot);
            await writeFile(join(targetRoot, 'a.ts'), 'abc');
            const targetPath = (path: string) => resolve(targetRoot, relative(root, path));
            const log = join(base, 'messages.jsonl');
            const plugin = { provenance: 'external', source: { kind: 'path' }, pluginId: 'example.fixture',
                manifestPath: join(base, 'plugin.json') } as const;
            const registry = createResolvedContributionRegistry({
                systemTools: [{ ...plugin, definition: { id: 'editor-tool', title: 'Editor', executableNames: ['fixture-language-server'] } }],
                languageServers: [{ ...plugin, identity: { pluginId: 'example.fixture', localId: 'editor' },
                    definition: { id: 'editor', title: 'Editor', executable: { kind: 'systemTool', id: 'editor-tool' }, args: [],
                        languageIds: { typescript: 'typescript' } } }],
            });
            const target: WorkspaceSource = { ...localWorkspaceSource, kind: 'target', id: 'target:addresses', rootPath: root,
                commandPaths: { toCommandPath: targetPath, fromCommandPath: path => resolve(root, relative(targetRoot, path)) },
                open: (path, options) => localWorkspaceSource.open(targetPath(path), options),
                readFile: path => localWorkspaceSource.readFile(targetPath(path)),
                resolveExecutable: command => join(targetRoot, command),
                spawn: () => localWorkspaceSource.spawn({ command: process.execPath, cwd: targetRoot,
                    args: [resolve('src/lsp/__fixtures__/languageServer.cjs'), log, JSON.stringify({
                        diagnosticsMode: 'push', pushDocumentDiagnostic: true, editingFeatures: true, outsideDefinition: true,
                    })] }),
            };
            await runWithWorkspaceSource(target, async () => {
                const host = createLanguageServerHost({ readCurrentContributionRegistry: () => registry });
                const request = { rootPath: root, path: 'a.ts' };
                try {
                    expect(await host.sync({ rootPath: root, op: { op: 'open', path: 'a.ts',
                        languageId: 'typescript', version: 1, text: 'abc', unsaved: false } }))
                        .toMatchObject({ status: 'ok', servers: [{ state: 'ready' }] });
                    const position = { line: 0, character: 0 };
                    const definition = await host.query({ ...request, kind: 'definition', position });
                    expect(definition).toMatchObject({ status: 'ok', locations: [{ path: join(base, 'outside.ts'), outsideWorkspace: true }] });
                    const messages = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
                    expect(messages).toEqual(expect.arrayContaining([
                        expect.objectContaining({ method: 'initialize', params: expect.objectContaining({ rootUri: pathToFileURL(targetRoot).href }) }),
                        expect.objectContaining({ method: 'textDocument/didOpen', params: { textDocument: expect.objectContaining({ uri: pathToFileURL(join(targetRoot, 'a.ts')).href }) } }),
                    ]));
                    await vi.waitFor(async () => expect(await host.query({ ...request, kind: 'diagnostics' }))
                        .toMatchObject({ status: 'ok', diagnostics: [{ path: 'a.ts', message: 'Target diagnostic' }] }));
                    expect(await host.query({ ...request, kind: 'formatting' })).toMatchObject({ status: 'ok', files: [{ path: 'a.ts' }] });
                    expect(await host.query({ ...request, kind: 'organizeImports' }))
                        .toMatchObject({ status: 'ok', files: [{ path: 'a.ts', edits: [{ text: 'organized' }] }] });
                } finally { await host.dispose(); }
            });
        });
    });

    it('starts the server through the source with long-lived streams, answers queries and stops it on dispose', async () => {
        await withTempDir('happier-lsp-target-', async root => {
            const log = join(root, 'messages.jsonl');
            await writeFile(log, '');
            const spawned: Array<{ command: string; args: readonly string[]; cwd?: string }> = [];
            const resolved: string[] = [];
            let exitedCode: unknown;
            // A target stand-in: it resolves the server on its own PATH and spawns it there.
            const target: WorkspaceSource = { ...localWorkspaceSource, kind: 'target', id: 'target:lsp',
                resolveExecutable: async name => { resolved.push(name); return '/target/bin/typescript-native'; },
                spawn: request => {
                    spawned.push(request);
                    const child = localWorkspaceSource.spawn({ command: process.execPath, cwd: request.cwd,
                        args: [resolve('src/lsp/__fixtures__/languageServer.cjs'), log, JSON.stringify({ editingFeatures: true, semanticRange: false })] });
                    child.once('close', code => { exitedCode = code; });
                    return child;
                } };
            const session = createServerSession({ definition, rootPath: root, workspaceRoot: root, onChange: () => undefined,
                openProtocol: createSourceLanguageServerProtocolOpener(createSourceLanguageServerCommands(target, () => ['typescript-native'])) });
            try {
                await session.open({ path: 'a.ts', languageId: 'typescript', text: 'abc\ndef', version: 1, unsaved: false });
                const tokens = await session.query({ path: 'a.ts', kind: 'semanticTokens', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } } });
                expect(tokens).toMatchObject({ value: { data: expect.any(Array) } });
                expect(resolved).toEqual(['typescript-native']);
                expect(spawned).toEqual([{ command: '/target/bin/typescript-native', args: ['--stdio'], cwd: root }]);
                const methods = String(await readFile(log, 'utf8')).trim().split('\n').map(line => (JSON.parse(line) as { method?: string }).method);
                expect(methods).toEqual(expect.arrayContaining(['initialize', 'initialized', 'textDocument/didOpen']));
            } finally {
                await session.dispose();
            }
            await vi.waitFor(() => expect(exitedCode).not.toBeUndefined());
        });
    });

    it('reports a server that is not installed in the target as unavailable without spawning', async () => {
        const spawned: unknown[] = [];
        const target: WorkspaceSource = { ...localWorkspaceSource, kind: 'target', id: 'target:empty',
            resolveExecutable: async () => null, spawn: request => { spawned.push(request); return localWorkspaceSource.spawn(request); } };
        const open = createSourceLanguageServerProtocolOpener(createSourceLanguageServerCommands(target, () => ['typescript-native']));
        await expect(open({ definition, rootPath: '/workspace', processOwner: { kind: 'service', serviceId: 'lsp:test', pluginId: 'example.fixture' },
            signal: new AbortController().signal })).rejects.toMatchObject({ code: 'server_missing' });
        expect(spawned).toEqual([]);
    });
});
