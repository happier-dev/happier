import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';

import {
  DaemonFilesystemListDirectoryResponseSchema,
  RPC_METHODS,
  WorkspaceFaviconResolveResponseV1Schema,
  type WorkspaceFaviconResolveResponseV1,
} from '@happier-dev/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { listMachineBrowseDirectory } from '@/rpc/handlers/machineFileBrowser/listMachineBrowseDirectory';
import { registerWorkspaceFaviconHandlers } from './registerWorkspaceFaviconHandlers';
import { registerOwnerFilesystemRpcHandlers } from '../fileSystem.testkit';

type Handler = (payload: unknown) => unknown | Promise<unknown>;

function createRegistrar(): { handlers: Map<string, Handler>; registrar: RpcHandlerRegistrar } {
  const handlers = new Map<string, Handler>();
  return {
    handlers,
    registrar: {
      registerHandler: <TRequest, TResponse>(method: string, handler: (payload: TRequest) => TResponse | Promise<TResponse>) => {
        handlers.set(method, (payload: unknown) => handler(payload as TRequest));
      },
    },
  };
}

describe('registerWorkspaceFaviconHandlers', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0).each(['unavailable first', 'unavailable last', 'both unavailable'] as const)(
    'checks independent authorized roots for browsing and favicons (%s)',
    async (scenario) => {
      const fixture = mkdtempSync(join(tmpdir(), 'happier-workspace-favicon-roots-'));
      tempDirs.push(fixture);
      const checkout = join(fixture, 'checkout');
      const inaccessibleParent = join(fixture, 'inaccessible');
      const unreadable = join(inaccessibleParent, 'one');
      const alsoUnreadable = join(inaccessibleParent, 'two');
      mkdirSync(checkout);
      writeFileSync(join(checkout, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" />');
      mkdirSync(unreadable, { recursive: true });
      mkdirSync(alsoUnreadable);
      const roots = scenario === 'unavailable first' ? [unreadable, checkout]
        : scenario === 'unavailable last' ? [checkout, unreadable]
        : [unreadable, alsoUnreadable];
      const accessPolicy = { kind: 'restrictedRoots', roots } as const;
      const { handlers, registrar } = createRegistrar();
      registerOwnerFilesystemRpcHandlers(registrar, checkout, { accessPolicy });
      registerWorkspaceFaviconHandlers(registrar, { defaultDirectory: checkout, accessPolicy });
      const browse = handlers.get(RPC_METHODS.LIST_DIRECTORY);
      const favicon = handlers.get(RPC_METHODS.WORKSPACE_FAVICON_RESOLVE);
      if (!browse || !favicon) throw new Error('Expected filesystem handlers');
      chmodSync(inaccessibleParent, 0o000);
      const { outcomes, ownFailure } = await (async () => {
        try {
          return {
            outcomes: await Promise.allSettled([browse({ path: checkout }), favicon({ workspacePath: checkout })]),
            ownFailure: await Promise.allSettled([browse({ path: unreadable }), favicon({ workspacePath: unreadable })]),
          };
        } finally {
          chmodSync(inaccessibleParent, 0o700);
        }
      })();
      if (scenario === 'both unavailable') {
        expect(outcomes).toMatchObject([
          { status: 'fulfilled', value: { success: false, errorCode: 'access_denied' } },
          { status: 'fulfilled', value: { success: false, errorCode: 'INVALID_WORKSPACE_PATH' } },
        ]);
      } else {
        expect(outcomes).toMatchObject([
          { status: 'fulfilled', value: { success: true, entries: [expect.objectContaining({ name: 'favicon.svg' })] } },
          { status: 'fulfilled', value: { success: true, found: true, relativePath: 'favicon.svg' } },
        ]);
      }
      expect(ownFailure).toMatchObject([
        { status: 'fulfilled', value: { success: false, errorCode: 'access_denied' } },
        { status: 'fulfilled', value: { success: false, errorCode: 'INVALID_WORKSPACE_PATH' } },
      ]);
    },
  );

  it('resolves the first supported favicon candidate inside the workspace', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-workspace-favicon-'));
    tempDirs.push(root);
    mkdirSync(join(root, 'public'), { recursive: true });
    writeFileSync(join(root, 'public', 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" />');

    const { handlers, registrar } = createRegistrar();
    registerWorkspaceFaviconHandlers(registrar, {
      defaultDirectory: root,
      accessPolicy: { kind: 'restrictedRoots', roots: [root] },
    });

    const handler = handlers.get(RPC_METHODS.WORKSPACE_FAVICON_RESOLVE);
    if (!handler) throw new Error('expected workspace favicon handler');

    const response = await handler({ workspacePath: root }) as WorkspaceFaviconResolveResponseV1;

    expect(response).toMatchObject({
      success: true,
      found: true,
      relativePath: 'public/favicon.svg',
      mimeType: 'image/svg+xml',
    });
    if (response.success && response.found) {
      expect(Buffer.from(response.contentBase64, 'base64').toString('utf8')).toContain('<svg');
    }
  });

  it('reads a pre-epoch favicon and its sibling directory listing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-workspace-favicon-'));
    tempDirs.push(root);
    const iconPath = join(root, 'favicon.svg');
    const epochPath = join(root, 'epoch.txt');
    writeFileSync(iconPath, '<svg xmlns="http://www.w3.org/2000/svg" />');
    writeFileSync(epochPath, '');
    const beforeEpoch = new Date(-1000);
    const epoch = new Date(0);
    utimesSync(iconPath, beforeEpoch, beforeEpoch);
    utimesSync(epochPath, epoch, epoch);

    const list = DaemonFilesystemListDirectoryResponseSchema.parse(await listMachineBrowseDirectory({
      raw: { path: root },
      roots: [{ id: root, label: root, path: root }],
      maxEntries: 10,
      statConcurrency: 2,
    }));
    expect(list).toMatchObject({
      ok: true,
      entries: [
        { name: 'epoch.txt', modified: 0 },
        { name: 'favicon.svg', modified: -1000 },
      ],
    });

    const { handlers, registrar } = createRegistrar();
    registerWorkspaceFaviconHandlers(registrar, {
      defaultDirectory: root,
      accessPolicy: { kind: 'restrictedRoots', roots: [root] },
    });
    const response = await handlers.get(RPC_METHODS.WORKSPACE_FAVICON_RESOLVE)?.({ workspacePath: root });
    expect(WorkspaceFaviconResolveResponseV1Schema.parse(response)).toMatchObject({
      success: true,
      found: true,
      relativePath: 'favicon.svg',
      modifiedMs: -1000,
    });
  });

  it('uses the next icon when the first one is an empty file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-workspace-favicon-'));
    tempDirs.push(root);
    mkdirSync(join(root, 'public'), { recursive: true });
    writeFileSync(join(root, 'favicon.ico'), '');
    writeFileSync(join(root, 'public', 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" />');
    const { handlers, registrar } = createRegistrar();
    registerWorkspaceFaviconHandlers(registrar, {
      defaultDirectory: root,
      accessPolicy: { kind: 'restrictedRoots', roots: [root] },
    });
    expect(await handlers.get(RPC_METHODS.WORKSPACE_FAVICON_RESOLVE)?.({ workspacePath: root }))
      .toMatchObject({ success: true, found: true, relativePath: 'public/favicon.svg' });
  });

  it('uses relative icon links discovered in an index file without escaping the workspace', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-workspace-favicon-'));
    tempDirs.push(root);
    mkdirSync(join(root, 'assets'), { recursive: true });
    writeFileSync(join(root, 'index.html'), '<link rel="icon" href="/assets/app-icon.png">');
    writeFileSync(join(root, 'assets', 'app-icon.png'), 'png');

    const { handlers, registrar } = createRegistrar();
    registerWorkspaceFaviconHandlers(registrar, {
      defaultDirectory: root,
      accessPolicy: { kind: 'restrictedRoots', roots: [root] },
    });

    const response = await handlers.get(RPC_METHODS.WORKSPACE_FAVICON_RESOLVE)?.({ workspacePath: root }) as WorkspaceFaviconResolveResponseV1;

    expect(response).toMatchObject({
      success: true,
      found: true,
      relativePath: 'assets/app-icon.png',
      mimeType: 'image/png',
    });
  });

  it.each([
    { href: './icons/app.png', picked: 'src/icons/app.png' },
    { href: '/icons/app.png', picked: 'public/icons/app.png' },
  ])('resolves $href from a nested HTML index', async ({ href, picked }) => {
    const root = mkdtempSync(join(tmpdir(), 'happier-workspace-favicon-'));
    tempDirs.push(root);
    for (const prefix of ['', 'src', 'public']) {
      mkdirSync(join(root, prefix, 'icons'), { recursive: true });
      writeFileSync(join(root, prefix, 'icons', 'app.png'), 'png');
    }
    writeFileSync(join(root, 'src', 'index.html'), `<link rel="icon" href="${href}">`);

    const { handlers, registrar } = createRegistrar();
    registerWorkspaceFaviconHandlers(registrar, {
      defaultDirectory: root,
      accessPolicy: { kind: 'restrictedRoots', roots: [root] },
    });

    const response = await handlers.get(RPC_METHODS.WORKSPACE_FAVICON_RESOLVE)?.({ workspacePath: root });
    expect(WorkspaceFaviconResolveResponseV1Schema.parse(response))
      .toMatchObject({ success: true, found: true, relativePath: picked });
  });

  it('finds icons declared by nested package roots in monorepo workspaces', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-workspace-favicon-'));
    tempDirs.push(root);
    mkdirSync(join(root, 'apps', 'ui', 'src'), { recursive: true });
    mkdirSync(join(root, 'apps', 'ui', 'public'), { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
    writeFileSync(join(root, 'apps', 'ui', 'package.json'), JSON.stringify({ name: 'ui' }));
    writeFileSync(join(root, 'apps', 'ui', 'src', 'root.tsx'), "export const links = () => [{ rel: 'icon', href: '/logo.png' }];");
    writeFileSync(join(root, 'apps', 'ui', 'public', 'logo.png'), 'png');

    const { handlers, registrar } = createRegistrar();
    registerWorkspaceFaviconHandlers(registrar, {
      defaultDirectory: root,
      accessPolicy: { kind: 'restrictedRoots', roots: [root] },
    });

    const response = await handlers.get(RPC_METHODS.WORKSPACE_FAVICON_RESOLVE)?.({ workspacePath: root }) as WorkspaceFaviconResolveResponseV1;

    expect(response).toMatchObject({
      success: true,
      found: true,
      relativePath: 'apps/ui/public/logo.png',
      mimeType: 'image/png',
    });
  });

  it('finds a later object icon declaration regardless of property order', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-workspace-favicon-'));
    tempDirs.push(root);
    mkdirSync(join(root, 'assets'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, 'src', 'root.tsx'),
      "export const links = () => [{ rel: 'icon' }, { href: '/assets/reversed.png', rel: 'shortcut icon' }];",
    );
    writeFileSync(join(root, 'assets', 'reversed.png'), 'png');

    const { handlers, registrar } = createRegistrar();
    registerWorkspaceFaviconHandlers(registrar, {
      defaultDirectory: root,
      accessPolicy: { kind: 'restrictedRoots', roots: [root] },
    });

    const response = await handlers.get(RPC_METHODS.WORKSPACE_FAVICON_RESOLVE)?.({ workspacePath: root }) as WorkspaceFaviconResolveResponseV1;

    expect(response).toMatchObject({
      success: true,
      found: true,
      relativePath: 'assets/reversed.png',
      mimeType: 'image/png',
    });
  });

  it('returns missing for workspaces without a supported icon and fails closed for disallowed roots', async () => {
    const allowedRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-favicon-'));
    const outsideRoot = mkdtempSync(join(tmpdir(), 'happier-workspace-favicon-outside-'));
    tempDirs.push(allowedRoot, outsideRoot);

    const { handlers, registrar } = createRegistrar();
    registerWorkspaceFaviconHandlers(registrar, {
      defaultDirectory: allowedRoot,
      accessPolicy: { kind: 'restrictedRoots', roots: [allowedRoot] },
    });

    expect(await handlers.get(RPC_METHODS.WORKSPACE_FAVICON_RESOLVE)?.({ workspacePath: allowedRoot })).toEqual({
      success: true,
      found: false,
    });

    expect(await handlers.get(RPC_METHODS.WORKSPACE_FAVICON_RESOLVE)?.({ workspacePath: outsideRoot })).toMatchObject({
      success: false,
      errorCode: 'INVALID_WORKSPACE_PATH',
    });
  });
});
