import * as React from 'react';
import type { AccountPetLibraryEntryV1 } from '@happier-dev/protocol/pets/accountLibrary';
import { createAccountPetReferenceV1, type PetAccountReferenceV1 } from '@happier-dev/protocol/pets/selection';

import {
  resolveBuiltInPetPackage,
  type BuiltInPetId,
} from '@/components/pets/builtIns/builtInPetRegistry';
import { petAddOutcomeOfImport, petAddOutcomeWithUndo, type PetAddOutcomeState } from '@/components/pets/add/petAddOutcomeModel';
import { usePetAddUndo, usePetImport, type PetImportUndo } from '@/components/pets/source/usePetImport';
import { usePetSettingsOpeners } from '@/components/pets/add/usePetSettingsOpeners';
import { presentPetSelectionFailure } from '@/components/pets/source/presentPetSelectionFailure';
import { usePetSelectionAction } from '@/components/pets/source/usePetSelectionAction';
import { BUILT_IN_PET_SUBTITLE_KEYS } from '@/components/settings/pets/devicePetSelector/constants';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import {
  SurfaceStateCard,
  type SurfaceStateSize,
} from '@/components/ui/surfaces/SurfaceStateCard';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useRegistryItem } from '@/registries/useRegistryItem';
import { useRegistrySourceDescriptor } from '@/registries/useRegistrySourceRevision';
import { useStorage, usePeripheralFeedDemand } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
  storePetArt,
} from './catalog/storePets';
import {
  StorePetListing,
  type StorePetListingFact,
  type StorePetListingState,
} from './StorePetListing';

export type StorePetListingReference =
  | Readonly<{
      kind: 'registry';
      sourceId: string;
      itemId: string;
      version?: string;
    }>
  | Readonly<{ kind: 'builtIn'; petId: BuiltInPetId }>;

/** The opened pet: a built-in from the app, or a registry pet read once through the registry owner. */
export function StorePetListingController(
  props: Readonly<{
    reference: StorePetListingReference;
    size: SurfaceStateSize;
    /** What stands in for a pet its catalog no longer has. */
    removed: React.ReactNode;
  }>,
) {
  return props.reference.kind === 'builtIn' ? (
    <BuiltInPetListing petId={props.reference.petId} />
  ) : (
    <RegistryPetListing {...props.reference} size={props.size} removed={props.removed} />
  );
}

function BuiltInPetListing(props: Readonly<{ petId: BuiltInPetId }>) {
  const pet = resolveBuiltInPetPackage(props.petId);
  const selectPet = usePetSelectionAction();
  const open = usePetSettingsOpeners();
  const art = React.useMemo(
    () => storePetArt({ kind: 'builtInPet', pet }),
    [pet],
  );
  const wearPet = React.useMemo<PetAccountReferenceV1>(
    () => ({ kind: 'builtIn', petId: props.petId }),
    [props.petId],
  );
  return (
    <StorePetListing
      testID="store.pet.listing"
      name={pet.manifest.displayName}
      meta={t('settingsPets.store.builtInByline')}
      description={t(BUILT_IN_PET_SUBTITLE_KEYS[props.petId])}
      sourceTitle="Happier"
      art={art}
      state={BUILT_IN_STATE}
      facts={NO_FACTS}
      reportUrl={null}
      onAdd={noop}
      wearPet={wearPet}
      onOpenSettingsPets={open.pets}
      onOpenFeatures={open.features}
      onMakeCompanion={() =>
        fireAndForget(
          selectPet({ petRef: { kind: 'builtIn', petId: props.petId } }).then(presentPetSelectionFailure),
          { tag: 'StorePetListing.companion' },
        )
      }
    />
  );
}

const BUILT_IN_STATE: StorePetListingState = { kind: 'builtIn' };
const HELD: StorePetListingState = { kind: 'added' };
const NO_FACTS: readonly StorePetListingFact[] = [];
const noop = () => {};

function RegistryPetListing(
  props: Readonly<{
    sourceId: string;
    itemId: string;
    version?: string;
    size: SurfaceStateSize;
    removed: React.ReactNode;
  }>,
) {
  const presented = useLayoutPresentationActive();
  const syncEnabled = useFeatureEnabled('pets.sync');
  usePeripheralFeedDemand('accountPets', presented && syncEnabled);
  const read = useRegistryItem(
    {
      kind: 'pet',
      sourceId: props.sourceId,
      itemId: props.itemId,
      ...(props.version ? { version: props.version } : {}),
    },
    presented,
  );
  const sourceTitle = useRegistrySourceDescriptor(props.sourceId, presented)?.title ?? t('capabilities.store.unnamedCatalog');
  const selectHeldPet = React.useCallback(
    (state: { accountPetsById: Readonly<Record<string, AccountPetLibraryEntryV1>> }): AccountPetLibraryEntryV1 | null => {
      let matched: AccountPetLibraryEntryV1 | null = null;
      for (const pet of Object.values(state.accountPetsById)) {
        if (
          pet.origin.kind === 'registry'
          && pet.origin.sourceId === props.sourceId
          && pet.origin.itemId === props.itemId
        ) {
          matched = pet;
        }
      }
      return matched;
    },
    [props.sourceId, props.itemId],
  );
  const held = useStorage(selectHeldPet);
  const importPet = usePetImport();
  const selectPet = usePetSelectionAction();
  const open = usePetSettingsOpeners();
  const [adding, setAdding] = React.useState(false);
  const [added, setAdded] = React.useState<Readonly<{ state: PetAddOutcomeState; undo: PetImportUndo | null }> | null>(null);
  // The import owner's Undo for the pet this listing just added; a reused pet never has one.
  const { progress: undoProgress, onUndo } = usePetAddUndo(added?.undo ?? null);
  const outcome = added ? petAddOutcomeWithUndo(added.state, undoProgress) : null;
  const summary = read.item?.summary ?? null;
  const pet = read.item?.payload.kind === 'pet' ? read.item.payload.pet : null;

  const onAdd = React.useCallback(() => {
    setAdding(true);
    setAdded(null);
    fireAndForget(
      (async () => {
        try {
          // The pet-import owner names the outcome; the listing only says it (one Action, one set of outcomes).
          setAdded(petAddOutcomeOfImport(await importPet({ source: { kind: 'registry', sourceId: props.sourceId, itemId: props.itemId } })));
        } finally {
          setAdding(false);
        }
      })(),
      { tag: 'StorePetListing.add' },
    );
  }, [importPet, props.sourceId, props.itemId]);

  const wearPet = React.useMemo(
    () => (held ? createAccountPetReferenceV1(held) : null),
    [held],
  );

  if (!summary && !read.loading && read.status?.state === 'not_found') return props.removed;
  if (!summary) {
    return read.loading || !read.error ? (
      <SurfaceStateCard
        kind="loading"
        size={props.size}
        testID="store.pet.listing.loading"
        title={t('common.loading')}
      />
    ) : (
      <SurfaceStateCard
        kind="error"
        size={props.size}
        testID="store.pet.listing.failed"
        title={t('capabilities.store.listing.failed')}
        diagnosticCode={read.status?.state ?? null}
        action={{ label: t('capabilities.store.retry'), onPress: read.refresh }}
      />
    );
  }
  // Held: the library's word, unless this listing just added it (then its Undo stands beside it).
  const state: StorePetListingState = held
    ? outcome?.kind === 'addedNow' ? outcome : HELD
    : !syncEnabled
      ? { kind: 'syncOff' }
      : adding
        ? { kind: 'adding' }
        : outcome ?? { kind: 'available' };
  // "Looks around" is said by the listing from the sheet's decoded atlas, never from the registry's label.
  const facts: StorePetListingFact[] = [
    {
      key: 'licence',
      value: summary.license?.trim() || t('settingsPets.store.notStated'),
      note: t('settingsPets.store.terms', { source: sourceTitle }),
    },
    ...(summary.updatedAt
      ? [
          {
            key: 'published' as const,
            value: formatCalendarDate(summary.updatedAt),
          },
        ]
      : []),
  ];
  const registryArt = storePetArt(summary);
  // A held pet's atlas facts are the server's (decoded when it was added); before that the listing decodes the sheet.
  const art = registryArt && held ? { ...registryArt,
    ...(held.manifest.spriteVersionNumber ? { spriteVersionNumber: held.manifest.spriteVersionNumber } : {}),
    ...(held.hasNeutralLookCell === undefined ? {} : { hasNeutralLookCell: held.hasNeutralLookCell }) } : registryArt;
  return (
    <StorePetListing
      testID="store.pet.listing"
      name={summary.title}
      publisher={summary.publisher}
      meta={
        summary.publisher
          ? `${summary.publisher.name} · ${sourceTitle}`
          : sourceTitle
      }
      description={summary.description?.trim() || null}
      sourceTitle={sourceTitle}
      art={art}
      state={state}
      facts={facts}
      reportUrl={pet?.reportUrl ?? summary.petMetadata?.reportUrl ?? null}
      onAdd={onAdd}
      onOpenSettingsPets={open.pets}
      onOpenFeatures={open.features}
      {...(wearPet ? { wearPet } : {})}
      {...(onUndo ? { onUndo } : {})}
      {...(held
        ? {
            onMakeCompanion: () =>
              fireAndForget(
                selectPet({
                  petRef: {
                    kind: 'accountPet',
                    accountPetId: held.accountPetId,
                  },
                }).then(presentPetSelectionFailure),
                { tag: 'StorePetListing.companion' },
              ),
          }
        : {})}
    />
  );
}
