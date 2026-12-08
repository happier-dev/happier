import { describe, expect, it } from 'vitest';

import {
  createActionExecutor,
  type ActionExecutorDeps,
} from './actionExecutor.js';
import { getActionSpec, PUBLIC_ACTION_OUTPUT_SCHEMAS } from './actionSpecs.js';
import type { PromptLibraryCatalogSnapshotV1 } from '../prompts/library/promptLibraryCatalogV1.js';

type Folder = Readonly<{ id: string; name: string; parentId?: string }>;

const context = {
  surface: 'ui',
  authority: 'present_user',
  serverId: 'home',
} as const;

function createExecutor(
  catalog: () => PromptLibraryCatalogSnapshotV1,
  reads: { count: number },
) {
  const unavailable = async (): Promise<never> => {
    throw new Error('Unexpected host transport');
  };
  const deps: ActionExecutorDeps = {
    executionRunStart: unavailable,
    executionRunList: unavailable,
    executionRunGet: unavailable,
    detachedExecutionRunSend: unavailable,
    executionRunStop: unavailable,
    executionRunAction: unavailable,
    executionRunWait: unavailable,
    sessionOpen: unavailable,
    sessionFork: unavailable,
    sessionRollback: unavailable,
    sessionSpawnNew: unavailable,
    pathsListRecent: unavailable,
    machinesList: unavailable,
    serversList: unavailable,
    reviewEnginesList: unavailable,
    agentsBackendsList: unavailable,
    agentsModelsList: unavailable,
    sessionSendMessage: unavailable,
    sessionPermissionRespond: unavailable,
    sessionUserActionAnswer: unavailable,
    sessionModeSet: unavailable,
    sessionModesList: unavailable,
    sessionTargetPrimarySet: unavailable,
    sessionTargetTrackedSet: unavailable,
    sessionList: unavailable,
    sessionActivityGet: unavailable,
    sessionRecentMessagesGet: unavailable,
    resetGlobalVoiceAgent: unavailable,
    // The folder catalog's storage is the boundary; the folder Action and the options resolver stay real.
    artifactFolders: {
      serverId: 'home',
      assertCurrent: () => {},
      readCatalog: async () => {
        reads.count++;
        return { catalog: catalog() };
      },
      writeRecord: async () => {
        throw new Error('A folder choice must not write');
      },
      readArtifactHeaders: async () => [],
    },
  };
  return createActionExecutor(deps);
}

const ready = (folders: readonly Folder[]): PromptLibraryCatalogSnapshotV1 => ({
  status: 'ready',
  tombstones: [],
  diagnostics: [],
  rows: [
    {
      record: { key: 'folders', value: { v: 1, folders: [...folders] } },
      revision: 7,
    },
  ],
});

describe('Artifact folder choices', () => {
  it('offers the folder field as a choice of folders, never a typed folder id', () => {
    const field = getActionSpec('artifact.folder.set').inputHints?.fields.find(
      (entry) => entry.path === 'folderId',
    );
    expect(field).toMatchObject({
      widget: 'select',
      optionsSourceId: 'artifact.folders.available',
    });
  });

  it('lists every folder once in tree order, naming where a nested folder lives', async () => {
    const reads = { count: 0 };
    const executor = createExecutor(
      () =>
        ready([
          { id: 'social', name: 'Social', parentId: 'q4' },
          { id: 'drafts', name: 'Drafts' },
          { id: 'q4', name: 'Q4 launch' },
          { id: 'landing', name: 'Landing pages', parentId: 'q4' },
          { id: 'stories', name: 'Stories', parentId: 'social' },
        ]),
      reads,
    );
    const result = await executor.execute(
      'action.options.resolve',
      {
        actionId: 'artifact.folder.set',
        fieldPath: 'folderId',
        draftInput: { artifactId: 'doc-1' },
      },
      context,
    );
    if (!result.ok)
      throw new Error(`Expected folder choices, got ${result.errorCode}`);
    const options = PUBLIC_ACTION_OUTPUT_SCHEMAS[
      'action.options.resolve'
    ].parse(result.result).options;
    expect(
      options.map(({ value, label, description }) => ({
        value,
        label,
        description,
      })),
    ).toEqual([
      { value: 'drafts', label: 'Drafts', description: undefined },
      { value: 'q4', label: 'Q4 launch', description: undefined },
      { value: 'landing', label: 'Landing pages', description: 'Q4 launch' },
      { value: 'social', label: 'Social', description: 'Q4 launch' },
      { value: 'stories', label: 'Stories', description: 'Q4 launch › Social' },
    ]);
    // One opened picker reads the folder tree once.
    expect(reads.count).toBe(1);
  });

  it('keeps a folder whose parent is gone, and folders caught in a parent cycle, instead of dropping them', async () => {
    const executor = createExecutor(
      () =>
        ready([
          { id: 'orphan', name: 'Orphan', parentId: 'deleted' },
          { id: 'a', name: 'Archive' },
          { id: 'x', name: 'Loop X', parentId: 'y' },
          { id: 'y', name: 'Loop Y', parentId: 'x' },
        ]),
      { count: 0 },
    );
    const result = await executor.execute(
      'action.options.resolve',
      {
        optionsSourceId: 'artifact.folders.available',
        draftInput: {},
      },
      context,
    );
    if (!result.ok)
      throw new Error(`Expected folder choices, got ${result.errorCode}`);
    expect(
      PUBLIC_ACTION_OUTPUT_SCHEMAS['action.options.resolve']
        .parse(result.result)
        .options.map((option) => option.value),
    ).toEqual(['a', 'orphan', 'x', 'y']);
  });

  it('keeps the folder owner refusal instead of offering an empty tree', async () => {
    const executor = createExecutor(
      () => ({
        status: 'unavailable',
        reason: 'encryption-material-unavailable',
      }),
      { count: 0 },
    );
    expect(
      await executor.execute(
        'action.options.resolve',
        {
          optionsSourceId: 'artifact.folders.available',
          draftInput: {},
        },
        context,
      ),
    ).toMatchObject({
      ok: false,
      errorCode: 'encryption-material-unavailable',
    });
  });
});
