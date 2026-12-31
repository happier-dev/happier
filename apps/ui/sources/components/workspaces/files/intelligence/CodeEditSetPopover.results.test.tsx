import * as React from 'react';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DaemonLspApplyRequest } from '@happier-dev/protocol/machines/languageIntelligence';
import {
  DaemonWorkspaceFileReplaceApplyResponseSchema,
  type DaemonWorkspaceFileReplaceApplyRequest,
  type WorkspaceFileEditSetFile,
} from '@happier-dev/protocol/machines/workspaceFiles';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import {
  cleanupWorkspaceFileDetailsActionBoundary,
  installWorkspaceFileDetailsActionBoundary,
  installWorkspaceFileDetailsCommonModuleMocks,
  prepareWorkspaceFileDetailsActionBoundary,
} from '../details/workspaceFileDetails/workspaceFileDetailsTestHelpers';
import { applyWorkspaceFileReplace } from '../../../../../../cli/src/rpc/handlers/workspaceFileReplace';

const machine = vi.hoisted(() => ({ preview: vi.fn(), apply: vi.fn(), restore: vi.fn(), read: vi.fn() }));
const disk = vi.hoisted(() => ({ denyWriteTo: '' }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    access: async (...args: Parameters<typeof actual.access>) => {
      // The destination is readable and can be moved, but the OS denies writing to it.
      if (args[0] === disk.denyWriteTo && args[1] === actual.constants.W_OK) {
        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      }
      return actual.access(...args);
    },
  };
});
vi.mock('@/sync/ops/machineLanguageIntelligence', () => ({
  machineLanguageIntelligencePreviewAction: machine.preview,
  machineLanguageIntelligenceApplyAction: machine.apply,
}));
vi.mock('@/sync/ops/machineWorkspaceFileReplace', () => ({ machineWorkspaceFileReplaceApply: machine.restore }));
vi.mock('@/sync/ops/workspaceFileSystem/fileReadWrite', () => ({ workspaceReadFile: machine.read }));
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

installWorkspaceFileDetailsCommonModuleMocks({
  translate: (await vi.importActual<typeof import('@/text')>('@/text')).t,
});
installWorkspaceFileDetailsActionBoundary();

const { CodeEditSetPopover } = await import('./CodeEditSetPopover');
const { OverlayPortalProvider, OverlayPortalHost } = await import('@/components/ui/popover/OverlayPortal');

const original = 'old';
const updated = 'new';
const expectedHash = createHash('sha256').update(original).digest('hex');
const edit = { range: { start: { line: 0, character: 0 }, end: { line: 0, character: original.length } }, text: updated };
const movedFile = { path: 'before.ts', renameTo: 'after.ts', expectedHash, edits: [edit] };

let rootPath: string;
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>>;
let portal: ReturnType<typeof installReactDomPortalBoundaryForTests>;

beforeEach(async () => {
  browser = await installBrowserRuntimeForTests({ url: 'https://edit-set.test' });
  portal = installReactDomPortalBoundaryForTests();
  rootPath = await mkdtemp(join(tmpdir(), 'happier-edit-set-'));
});

afterEach(async () => {
  disk.denyWriteTo = '';
  standardCleanup();
  await cleanupWorkspaceFileDetailsActionBoundary();
  portal.restore();
  browser.restore();
  await rm(rootPath, { recursive: true, force: true });
});

async function apply(files: readonly WorkspaceFileEditSetFile[], surface: string) {
  const serverId = await prepareWorkspaceFileDetailsActionBoundary('m1', 'a');
  for (const { path } of files) await writeFile(join(rootPath, path), original);
  machine.preview.mockResolvedValue({ status: 'ok', kind: 'formatting', files });
  machine.apply.mockImplementation(async (_machineId: string, input: DaemonLspApplyRequest) => {
    if (input.operation.kind !== 'format') throw new Error('Expected the reviewed formatting operation');
    return DaemonWorkspaceFileReplaceApplyResponseSchema.parse(await applyWorkspaceFileReplace(
      { rootPath: input.rootPath, operation: { kind: 'editSet', files: input.operation.files } },
      rootPath, { kind: 'osUser' },
    ));
  });
  machine.restore.mockImplementation(async (_machineId: string, input: DaemonWorkspaceFileReplaceApplyRequest) =>
    DaemonWorkspaceFileReplaceApplyResponseSchema.parse(await applyWorkspaceFileReplace(input, rootPath, { kind: 'osUser' })));
  machine.read.mockImplementation(async (_target: unknown, path: string) => ({
    success: true,
    content: await readFile(join(rootPath, path), 'base64'),
  }));

  const screen = await renderScreen(
    <OverlayPortalProvider>
      <CodeEditSetPopover
        request={{ op: 'format', anchor: { x: 16, y: 48, width: 20, height: 16 }, line: 0, character: 0, symbol: '' }}
        scope={{ serverId, machineId: 'm1', rootPath }}
        accountId="a"
        filePath={files[0]!.path}
        languageId="typescript"
        readText={() => original}
        isUnsaved={() => false}
        save={async () => false}
        syncDocument={async () => null}
        sourceLabel={null}
        onRequestClose={() => {}}
      />
      <OverlayPortalHost />
    </OverlayPortalProvider>,
  );
  await vi.waitFor(() => expect(screen.findByTestId('code-edit-set-apply')).toBeTruthy());
  await screen.pressByTestIdAsync('code-edit-set-apply');
  await vi.waitFor(() => expect(screen.findHostByTestId('code-edit-set-result')).toBeTruthy());
  expect(Boolean(screen.findHostByTestId('code-edit-set-page'))).toBe(surface === 'page');
  return screen;
}

describe.each([{ surface: 'card', width: 390 }, { surface: 'page', width: 1000 }])('$surface results', ({ surface, width }) => {
  beforeEach(async () => {
    const { Dimensions } = await import('react-native');
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
  });

  it('reports a move with a refused text write as partial', async () => {
    disk.denyWriteTo = join(rootPath, 'after.ts');
    const screen = await apply([movedFile], surface);
    expect(await readdir(rootPath)).toEqual(['after.ts']);
    expect(await readFile(join(rootPath, 'after.ts'), 'utf8')).toBe(original);
    expect(screen.getTextContent(screen.findHostByTestId('code-edit-set-result')!)).toContain('Partly applied');
    const row = screen.findHostByTestId('code-edit-set-result-file')!;
    expect(screen.getTextContent(row)).toContain('before.ts → after.ts');
    expect(screen.getTextContent(row)).toContain('File moved, but its text wasn’t changed');
    expect(screen.findByTestId('code-edit-set-undo')).toBeTruthy();
  });

  it('shows completed, partial and skipped rows, then undoes just the changes that landed', async () => {
    disk.denyWriteTo = join(rootPath, 'after.ts');
    const screen = await apply([
      { path: 'first.ts', expectedHash, edits: [edit] },
      movedFile,
      { path: 'later.ts', expectedHash, edits: [edit] },
    ], surface);
    const result = () => screen.getTextContent(screen.findHostByTestId('code-edit-set-result')!);
    expect.soft(result()).toContain('Partly applied');
    const rows = screen.findAllHostsByTestId('code-edit-set-result-file').map(row => screen.getTextContent(row));
    expect.soft(rows).toEqual([
      'first.ts',
      expect.stringContaining('File moved, but its text wasn’t changed'),
      expect.stringContaining('Skipped'),
    ]);
    expect(await readFile(join(rootPath, 'first.ts'), 'utf8')).toBe(updated);
    expect(await readFile(join(rootPath, 'after.ts'), 'utf8')).toBe(original);
    expect(await readFile(join(rootPath, 'later.ts'), 'utf8')).toBe(original);
    await writeFile(join(rootPath, 'later.ts'), 'independent edit');
    await screen.pressByTestIdAsync('code-edit-set-undo');
    await vi.waitFor(() => expect(result()).toContain('Undone in 2 files'));
    expect((await readdir(rootPath)).sort()).toEqual(['before.ts', 'first.ts', 'later.ts']);
    expect(await readFile(join(rootPath, 'before.ts'), 'utf8')).toBe(original);
    expect(await readFile(join(rootPath, 'first.ts'), 'utf8')).toBe(original);
    expect(await readFile(join(rootPath, 'later.ts'), 'utf8')).toBe('independent edit');
  });

  it('reports a write failure after an earlier edit succeeded', async () => {
    disk.denyWriteTo = join(rootPath, 'refused.ts');
    const screen = await apply([
      { path: 'first.ts', expectedHash, edits: [edit] },
      { path: 'refused.ts', expectedHash, edits: [edit] },
      { path: 'later.ts', expectedHash, edits: [edit] },
    ], surface);
    const result = screen.findHostByTestId('code-edit-set-result')!;
    expect(screen.getTextContent(result)).toContain('Partly applied');
    const rows = screen.findAllHostsByTestId('code-edit-set-result-file').map(row => screen.getTextContent(row));
    expect(rows).toEqual(['first.ts', expect.stringContaining('Couldn’t write'), 'later.ts Skipped']);
    expect(await readFile(join(rootPath, 'first.ts'), 'utf8')).toBe(updated);
    expect(await readFile(join(rootPath, 'refused.ts'), 'utf8')).toBe(original);
    expect(await readFile(join(rootPath, 'later.ts'), 'utf8')).toBe(original);
  });

  it('says that the new name is in use, and keeps "changed" for a file that changed', async () => {
    await writeFile(join(rootPath, 'after.ts'), 'someone else’s file');
    const taken = await apply([movedFile, { path: 'later.ts', expectedHash, edits: [edit] }], surface);
    expect(taken.getTextContent(taken.findHostByTestId('code-edit-set-result')!)).toContain('Nothing was changed');
    expect(taken.findAllHostsByTestId('code-edit-set-result-file').map(row => taken.getTextContent(row))).toEqual([
      expect.stringContaining('A file with this name already exists. Choose another name.'), expect.stringContaining('Skipped')]);
    expect(await readFile(join(rootPath, 'after.ts'), 'utf8')).toBe('someone else’s file');
    expect(await readFile(join(rootPath, 'later.ts'), 'utf8')).toBe(original);
    standardCleanup();

    const changed = await apply([{ path: 'later.ts', expectedHash: '0'.repeat(64), edits: [edit] }], surface);
    expect(changed.getTextContent(changed.findHostByTestId('code-edit-set-result-file')!)).toContain('Changed since the preview');
  });

  it('says so when Undo moved a file back without restoring its text', async () => {
    const screen = await apply([movedFile], surface);
    disk.denyWriteTo = join(rootPath, 'before.ts');
    await screen.pressByTestIdAsync('code-edit-set-undo');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Undo couldn’t finish'));
    expect(await readFile(join(rootPath, 'before.ts'), 'utf8')).toBe(updated);
  });

  it('keeps the success result when every write succeeds', async () => {
    const screen = await apply([movedFile, { path: 'later.ts', expectedHash, edits: [edit] }], surface);
    expect(screen.getTextContent(screen.findHostByTestId('code-edit-set-result')!)).toContain('Done');
    expect(await readFile(join(rootPath, 'after.ts'), 'utf8')).toBe(updated);
    expect(await readFile(join(rootPath, 'later.ts'), 'utf8')).toBe(updated);
  });
});
