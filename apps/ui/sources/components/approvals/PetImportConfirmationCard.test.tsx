import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountPetLibraryEntryV1 } from '@happier-dev/protocol/pets/accountLibrary';
import type { PetImportConfirmationV1, PetImportOutcomeV1 } from '@happier-dev/protocol/pets/importActionV1';
import { PET_ATLAS_V2 } from '@happier-dev/protocol/pets/constants';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { PetPoseGrid } from '@/components/pets/render/PetPoseGrid';
import { createDeferred, renderScreen, standardCleanup, withPopoverWebGlobals } from '@/dev/testkit';

vi.mock('@/utils/web/radixCjs', async () =>
  (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const readPreview = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
  machineRpcWithServerScope: readPreview,
}));

const { PetImportConfirmationCard } = await import('./PetImportConfirmationCard');
const { t } = await import('@/text');

const pet = {
  accountPetId: 'pet-capy',
  packageFormat: 'codex-compatible-atlas-v1',
  origin: { kind: 'manualImport' },
  digest: 'sha256:x',
  sizeBytes: 1,
  createdAt: 0,
  updatedAt: 0,
  manifest: { id: 'capy', displayName: 'Capy', description: 'Capy', spritesheetPath: 'spritesheet.webp' },
  spritesheetAssetRef: { assetId: 'a', mediaType: 'image/webp', digest: 'sha256:x', sizeBytes: 1 },
} as AccountPetLibraryEntryV1;

function confirmation(outcome: PetImportOutcomeV1 | null): PetImportConfirmationV1 {
  return {
    actionId: 'pet.import',
    input: { source: { kind: 'machine', machineId: 'machine-1', sourceKey: 'source-1' } },
    preview: {
      validation: {
        ok: true, manifest: pet.manifest, mediaType: 'image/webp', digest: 'sha256:x', width: 1536, height: 1872,
      },
      previewHandle: { kind: 'daemonSourceKey', sourceKey: 'source-1' },
    },
    outcome,
  } as unknown as PetImportConfirmationV1;
}

let restorePopoverGlobals: (() => void) | undefined;
beforeEach(() => { restorePopoverGlobals = withPopoverWebGlobals(); });
afterEach(async () => { restorePopoverGlobals?.(); await standardCleanup(); });

describe('the Session pet card after Keep (R12 §16: the Store listing\'s outcome)', () => {
  it('shows the requested sheet with its own atlas only after the preview read succeeds', async () => {
    const served = await serveActionHomes({ homes: [{ key: 'preview', serverUrl: 'https://pet-preview.test', accountId: 'owner' }], route: () => undefined });
    const waiting = createDeferred<unknown>();
    readPreview.mockReturnValueOnce(waiting.promise);
    const original = confirmation(null);
    const v2 = { ...original, preview: { ...original.preview, validation: { ...original.preview.validation,
      width: PET_ATLAS_V2.width, height: PET_ATLAS_V2.height } } };
    const card = <PetImportConfirmationCard serverId={served.homes.preview!.profileId} confirmation={v2} testID="card" />;
    try {
      const first = await renderScreen(card);
      await vi.waitFor(() => expect(readPreview).toHaveBeenCalledOnce());
      expect(first.findByTestId('card.poses')).toBeNull();
      await act(async () => { waiting.resolve({ ok: false, errorCode: 'not_found', error: 'Preview unavailable' }); });
      expect(first.findByTestId('card.poses')).toBeNull();
      await first.unmount();

      readPreview.mockResolvedValueOnce({ sourceKey: 'source-1', mediaType: 'image/webp',
        digest: 'sha256:x', dataBase64: 'AQID', sizeBytes: 3 });
      const second = await renderScreen(card);
      await vi.waitFor(() => expect(second.findByTestId('card.poses')).not.toBeNull());
      expect(second.findAllByType(PetPoseGrid)[0]?.props).toMatchObject({
        spritesheetSource: 'data:image/webp;base64,AQID', spriteVersionNumber: 2,
      });
    } finally {
      waiting.resolve(null);
      await standardCleanup();
      await served.dispose();
      readPreview.mockReset();
    }
  });

  it('says Added and offers Use as a Bot\'s face…, Make it my companion and Undo for a pet the Add created', async () => {
    const screen = await renderScreen(<PetImportConfirmationCard serverId={null} testID="card"
      confirmation={confirmation({ kind: 'added', pet, undo: { actionId: 'pet.delete', input: { accountPetId: 'pet-capy' } } })} />);
    expect(screen.getTextContent()).toContain(t('settingsPets.store.addedNow'));
    expect(screen.getTextContent()).not.toContain(t('settingsPets.store.checkedAll'));
    expect(screen.findByTestId('card:useAsFace')).not.toBeNull();
    expect(screen.findByTestId('card:companion')).not.toBeNull();
    expect(screen.findByTestId('card:undo')).not.toBeNull();
  });

  it('only offers Make companion on the Home that returned the pet receipt', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    const before = storage.getState().settingsScope;
    const served = await serveActionHomes({ homes: [
      { key: 'origin', serverUrl: 'https://pet-origin.test', accountId: 'alice' },
      { key: 'other', serverUrl: 'https://pet-other.test', accountId: 'bob' },
    ], route: () => undefined });
    const origin = served.homes.origin!.profileId;
    try {
      storage.setState({ settingsScope: { serverId: origin, accountId: 'alice' } });
      const screen = await renderScreen(<PetImportConfirmationCard serverId={origin} testID="card"
        confirmation={confirmation({ kind: 'added', pet, reused: true })} />);
      expect(screen.findByTestId('card:companion')).not.toBeNull();
      await act(async () => storage.setState({ settingsScope: { serverId: served.homes.other!.profileId, accountId: 'bob' } }));
      expect(screen.findByTestId('card:companion')).toBeNull();
      await act(async () => storage.setState({ settingsScope: { serverId: origin, accountId: 'alice' } }));
      expect(screen.findByTestId('card:companion')).not.toBeNull();
    } finally {
      storage.setState({ settingsScope: before });
      await standardCleanup();
      await served.dispose();
    }
  });

  it('offers no Undo for a reused pet, so the pet you already had survives', async () => {
    const screen = await renderScreen(<PetImportConfirmationCard serverId={null} testID="card"
      confirmation={confirmation({ kind: 'added', pet, reused: true })} />);
    expect(screen.findByTestId('card:useAsFace')).not.toBeNull();
    expect(screen.findByTestId('card:undo')).toBeNull();
  });

  it('says a refusal in the listing\'s words, and the check line before Keep', async () => {
    const full = await renderScreen(<PetImportConfirmationCard serverId={null} testID="card"
      confirmation={confirmation({ kind: 'library_full', errorCode: 'quota_exceeded' })} />);
    expect(full.findByTestId('card:libraryFull')).not.toBeNull();
    expect(full.findByTestId('card:useAsFace')).toBeNull();
    const before = await renderScreen(<PetImportConfirmationCard serverId={null} testID="card" confirmation={confirmation(null)} />);
    expect(before.getTextContent()).toContain(t('settingsPets.store.checkedAll'));
  });
});
