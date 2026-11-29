import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invokeTestInstanceHandler, renderScreen } from '@/dev/testkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { PromptFoldersV1 } from '@happier-dev/protocol/prompts/library/promptFoldersV1';

const counters = vi.hoisted(() => ({
  resolveOrgCalls: 0,
}));

vi.mock('@happier-dev/protocol/artifacts/artifactOrganizationV1', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/protocol/artifacts/artifactOrganizationV1')>();
  return {
    ...actual,
    resolveArtifactOrganizationHeaderV1: ((...args: Parameters<typeof actual.resolveArtifactOrganizationHeaderV1>) => {
      counters.resolveOrgCalls++;
      return actual.resolveArtifactOrganizationHeaderV1(...args);
    }) as typeof actual.resolveArtifactOrganizationHeaderV1,
  };
});

vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit');
  return createExpoRouterMock().module;
});
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit');
  return createModalModuleMock().module;
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit');
  return createTextModuleMock();
});

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { ArtifactsBrowser } from './ArtifactsBrowserScreen';
import * as artifactBrowserModel from './artifactBrowserModel';
import { projectAccountStorageItems } from '@/components/storage/account/accountStorageModel';

afterEach(() => {
  counters.resolveOrgCalls = 0;
  vi.restoreAllMocks();
});

function makeArtifacts(count: number): DecryptedArtifact[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `art-${index}`,
    title: `Document ${index}`,
    isDecrypted: true,
    header: { title: `Document ${index}` },
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    body: `Body ${index}`,
    createdAt: Date.now() - index * 1000,
    updatedAt: Date.now() - index * 1000,
    access: 'owner',
    storageMode: 'plain',
  }));
}

const FOLDERS: PromptFoldersV1 = {
  v: 1,
  folders: [
    { id: 'folder-a', name: 'Alpha', parentId: null },
    { id: 'folder-b', name: 'Beta', parentId: 'folder-a' },
  ],
  artifactHeadersById: {
    'art-0': { folderId: 'folder-a', tags: ['spec'] },
    'art-1': { folderId: 'folder-b', tags: ['design'] },
  },
};

describe('ArtifactsBrowser single-pass classification contract', () => {
  it('classifies and organizes each artifact once on mount and zero times on search or sort changes', async () => {
    const N = 12;
    const artifacts = makeArtifacts(N);
    counters.resolveOrgCalls = 0;

    const screen = await renderScreen(
      <InjectedAuthProvider credentials={null}>
        <AppPaneProvider>
          <ArtifactsBrowser
            artifacts={artifacts}
            folders={FOLDERS}
            loaded
            loadFailed={false}
            onRetry={() => {}}
            usage={null}
          />
        </AppPaneProvider>
      </InjectedAuthProvider>,
    );
    await act(async () => {
      invokeTestInstanceHandler(screen.findHostByTestId('artifacts:collection:stage'), 'onLayout', {
        nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 800 } },
      });
    });

    // Must classify/organize each artifact exactly once on mount (not 2N-5N).
    expect(counters.resolveOrgCalls).toBe(N);

    // Search query change must not re-parse organization headers.
    await screen.pressByTestIdAsync('artifacts:search:toggle');
    await act(async () => {
      invokeTestInstanceHandler(screen.findHostByTestId('artifacts:search'), 'onChangeText', 'Document 1');
    });
    expect(counters.resolveOrgCalls).toBe(N);

    // Sort change must not re-parse organization headers.
    const sortChip = screen.findAll((node) => node.props.filter?.testID === 'artifacts:sort').at(0);
    expect(sortChip).toBeDefined();
    await act(async () => {
      sortChip!.props.filter.onChange('title_asc');
    });
    expect(counters.resolveOrgCalls).toBe(N);
  });

  it('projectAccountStorageItems projects each item without calling projectArtifactBrowserRows per item', () => {
    const artifacts = makeArtifacts(8);
    const byId = new Map(artifacts.map((a) => [a.id, a]));
    const items = artifacts.map((a) => ({
      id: a.id,
      kind: 'artifacts' as const,
      storedSizeBytes: 1024,
      createdAt: a.createdAt,
      location: { kind: 'artifact' as const, artifactId: a.id },
      viewerMayRemove: true,
      viewerMayTrim: false,
    }));
    const rowsSpy = vi.spyOn(artifactBrowserModel, 'projectArtifactBrowserRows');
    const projected = projectAccountStorageItems(items, byId, FOLDERS);
    expect(projected).toHaveLength(8);
    expect(projected[0]!.folderName).toBe('Alpha');
    expect(projected[1]!.folderName).toBe('Beta');
    expect(rowsSpy).toHaveBeenCalledTimes(0);
  });
});
