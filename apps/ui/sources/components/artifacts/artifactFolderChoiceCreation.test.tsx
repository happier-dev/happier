// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import {
  installWebLockManagerMock,
  type WebLockManagerMockHandle,
} from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDeferred, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { getPromptLibraryCatalogValue, resetPromptLibraryCatalogSnapshotsForTests } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { observePromptLibraryCatalog, resetPromptLibraryCatalogEngineForTests } from '@/sync/engine/settings/promptLibraryCatalogEngine';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createActionInputForm } from '@/components/plugins/actions/actionInputForm';
import { ActionInputFormModal } from '@/components/plugins/actions/ActionInputFormModal';

const prompt = vi.hoisted(() => ({ answer: null as string | null, asked: 0 }));
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    View: 'View',
    ScrollView: 'ScrollView',
    TextInput: 'TextInput',
    Platform: {
      OS: 'web',
      select: ({
        web,
        default: fallback,
      }: {
        web?: unknown;
        default?: unknown;
      }) => web ?? fallback,
    },
  });
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock({
    router: { push: vi.fn(), back: vi.fn(), replace: vi.fn() },
  }).module;
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key) => key });
});
// The name prompt is the modal boundary; the person answers it.
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      spies: {
        prompt: async () => {
          prompt.asked++;
          return prompt.answer;
        },
      },
    }).module,
);
// Browser portal transport is outside the renderer's host tree; project portal children into this tree.
vi.mock('@/utils/web/reactDomCjs', () => {
  const portal = { createPortal: (children: React.ReactNode) => children };
  return { requireReactDOM: () => portal, preloadReactDOM: async () => portal };
});
// The field's choices float in the host's Popover; render it in place so the real rows are driven.
vi.mock(
  '@/components/ui/popover/Popover',
  async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
      importOriginal as never,
    ) as never,
);

let fixture:
  | Awaited<ReturnType<typeof createPlainArtifactHomeFixture>>
  | undefined;
let webLocks: WebLockManagerMockHandle | undefined;
let homeCount = 0;
beforeEach(() => {
  webLocks = installWebLockManagerMock();
});
afterEach(async () => {
  resetPromptLibraryCatalogEngineForTests();
  resetPromptLibraryCatalogSnapshotsForTests();
  await fixture?.dispose();
  fixture = undefined;
  webLocks?.restore();
  webLocks = undefined;
  prompt.answer = null;
  prompt.asked = 0;
});

/** The Move form exactly as the Docs browser opens it: the catalog Action's own hints, one Document chosen. */
async function openMoveForm(
  initial: readonly { id: string; name: string; parentId: string | null }[],
  options?: {
    handleRequest: (path: string) => Promise<Response> | null;
    observeRole: (scope: ServerAccountScope) => void;
  },
) {
  const boundary = createPromptLibraryCatalogBoundary({
    records: [{ key: 'folders', value: { v: 1, folders: [...initial] } }],
    revision: 4,
  });
  fixture = await createPlainArtifactHomeFixture(
    `https://folder-choice-${++homeCount}.test`,
    { handleRequest: async (path, init) => options?.handleRequest(path) ?? boundary.handle(path, init) },
  );
  const scope = captureActiveServerAccountScopeLifetime()?.scope;
  if (scope) options?.observeRole(scope);
  const spec = getActionSpec('artifact.folder.set');
  const form = createActionInputForm({
    presentation: {
      title: spec.title,
      description: null,
      inputHints: {
        ...spec.inputHints!,
        fields: spec.inputHints!.fields.filter(
          (field) => field.path === 'folderId',
        ),
      },
    },
    initialInput: { artifactId: 'document' },
    accountLifetime: captureActiveServerAccountScopeLifetime(),
    submit: async () => ({ ok: true }),
  });
  const screen = await renderScreen(
    <ActionInputFormModal form={form} onClose={vi.fn()} setChrome={vi.fn()} />,
  );
  const trigger = () =>
    screen
      .findAllByType('Pressable')
      .find(
        (node) =>
          String(node.props.accessibilityLabel ?? '').startsWith(
            `${spec.inputHints!.fields.find((field) => field.path === 'folderId')!.title}:`,
          ),
      );
  await vi.waitFor(() =>
    expect(
      trigger()?.props.disabled,
    ).toBe(false),
  );
  const footer = async () => {
    await pressTestInstanceAsync(trigger());
    return screen
      .findAllByType('Pressable')
      .find(
        (node) =>
          node.props.accessibilityLabel ===
          'artifacts.browser.folders.newFolderEllipsis',
      );
  };
  const folders = () => {
    const record = boundary.read('folders');
    if (record.key !== 'folders') throw new Error('Wrong record');
    return record.value.folders;
  };
  return { form, screen, footer, folders, requests: () => boundary.requests };
}

it('makes a new folder from the folder choice\'s own "New folder…" step and chooses it', async () => {
  const state = await openMoveForm([
    { id: 'drafts', name: 'Drafts', parentId: null },
  ]);
  const create = await state.footer();
  expect(create).toBeDefined();
  prompt.answer = '  Mood   boards ';
  await pressTestInstanceAsync(create);
  await vi.waitFor(() =>
    expect(state.folders()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Mood boards', parentId: null }),
      ]),
    ),
  );
  const made = state.folders().find((folder) => folder.name === 'Mood boards')!;
  await vi.waitFor(() => expect(state.form.getInput().folderId).toBe(made.id));
  // The choice reads its new folder once the folder choices are read again.
  await vi.waitFor(() =>
    expect(state.screen.getTextContent()).toContain('Mood boards'),
  );
});

it('creates and chooses a folder while the Role overrides read is unavailable', async () => {
  const roleReply = createDeferred<Response>();
  let stopRoleRead = () => {};
  try {
    const state = await openMoveForm([{ id: 'drafts', name: 'Drafts', parentId: null }], {
      handleRequest: path => path === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides` ? roleReply.promise : null,
      observeRole: scope => { stopRoleRead = observePromptLibraryCatalog(scope, 'role-overrides'); },
    });
    const scope = captureActiveServerAccountScopeLifetime()?.scope;
    if (!scope) throw new Error('Expected the form’s Account');
    await vi.waitFor(() => expect(getPromptLibraryCatalogValue(scope, 'folders').status).toBe('ready'));
    roleReply.resolve(Response.json({ error: 'unavailable' }, { status: 503 }));
    await vi.waitFor(() => expect(getPromptLibraryCatalogValue(scope, 'role-overrides')).toMatchObject({
      status: 'unavailable', reason: 'unreachable',
    }));
    prompt.answer = 'Notes';
    await pressTestInstanceAsync(await state.footer());
    await vi.waitFor(() => expect(state.folders()).toContainEqual(expect.objectContaining({ name: 'Notes' })));
    const made = state.folders().find(folder => folder.name === 'Notes');
    await vi.waitFor(() => expect(state.form.getInput().folderId).toBe(made?.id));
    expect(getPromptLibraryCatalogValue(scope, 'role-overrides')).toMatchObject({ status: 'unavailable', reason: 'unreachable' });
  } finally { stopRoleRead(); }
});

it('chooses the folder that already has the name rather than making a second one', async () => {
  const state = await openMoveForm([
    { id: 'drafts', name: 'Drafts', parentId: null },
  ]);
  prompt.answer = 'drafts';
  await pressTestInstanceAsync(await state.footer());
  await vi.waitFor(() => expect(state.form.getInput().folderId).toBe('drafts'));
  expect(state.requests()).toEqual([]);
});

it('leaves the choice and the folders alone when the name prompt is dismissed', async () => {
  const state = await openMoveForm([]);
  // With no folders yet the choice still opens, to its "New folder…" step.
  await pressTestInstanceAsync(await state.footer());
  await vi.waitFor(() => expect(prompt.asked).toBe(1));
  expect(state.form.getInput().folderId).toBeUndefined();
  expect(state.requests()).toEqual([]);
});
