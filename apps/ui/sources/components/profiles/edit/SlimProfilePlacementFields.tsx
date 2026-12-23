import * as React from 'react';
import { resolveLaunchProfilePlacementDirectoryIntentV1 } from '@happier-dev/protocol/profiles/launchPreferencesV1';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';

import { DropdownMenu, type DropdownMenuProps, type DropdownMenuSelection } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useAllProfileMachineInventorySnapshots } from '@/sync/domains/machines/useMachineInventorySnapshots';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * Where a profile's Sessions run, and how they obtain a checkout.
 *
 * `LaunchProfileV2` has owned `placement` and `checkout` since launch placement
 * landed, and every press already resolves them — but no editor could write
 * one, so they were schema a person could not reach. This is the writer, at the
 * canonical Launch Profile editor rather than in any one consumer: a Triage
 * action, an automation and a plain New Session all read the same preference,
 * so a Triage-only placement control would have been a second owner of the
 * same concept.
 *
 * Both stay PREFERENCES. `automatic` resolves against the project registry at
 * launch, `ask` always prefills the New Session screen, and `fixed` names one
 * execution target — never a stored resolution, never a worktree identity.
 *
 * A pin names a Machine through the New Session Machine picker. Opening the editor to
 * change the checkout never repoints a pin the profile already holds.
 */

type PlacementPreference = LaunchProfileV2['placement'];
type CheckoutPreference = LaunchProfileV2['checkout'];

const NONE = '__none__';
const AUTOMATIC = 'automatic';
const ASK = 'ask';
const FIXED = 'fixed';
const MANAGED = 'managed';
const CHOOSE_MACHINE = 'choose-machine';

type FixedPlacement = Extract<Exclude<PlacementPreference, string | null | undefined>, { fixed: unknown }>;
const fixedOf = (placement: PlacementPreference): FixedPlacement | null =>
    placement && typeof placement === 'object' && 'fixed' in placement ? placement : null;

function readPlacementSelection(placement: PlacementPreference): string {
    if (placement == null) return NONE;
    if (typeof placement === 'string') return placement;
    return 'fixed' in placement ? FIXED : MANAGED;
}

/** Choosing the held Machine again keeps it, with the folder a person typed. */
function nextPlacement(selection: string, held: PlacementPreference): PlacementPreference {
    if (selection === AUTOMATIC || selection === ASK) return selection;
    if (selection === MANAGED) return { kind: 'managed' };
    return selection === FIXED ? held : undefined;
}

function withPlacementDirectory(
    held: PlacementPreference,
    directory: string,
): PlacementPreference {
    const pinned = fixedOf(held);
    if (pinned === null) return held;
    const trimmed = directory.trim();
    return trimmed.length === 0
        ? { fixed: pinned.fixed }
        : { fixed: pinned.fixed, directory: trimmed };
}

/** Every Home that can answer has, and none still lists the pinned Machine. */
export function useSetupPlacementMachineMissing(placement: PlacementPreference): boolean {
    const fixed = fixedOf(placement)?.fixed ?? null;
    const snapshots = useAllProfileMachineInventorySnapshots(fixed !== null,
        fixed ? { scope: { serverId: fixed.serverId }, machineId: fixed.machineId } : undefined);
    return snapshots.some(snapshot => snapshot.kind === 'resolved' && snapshot.settled === true
        && snapshot.machines.length === 0);
}

/** The places a Setup can name: what it inherits, any Machine, no folder, or one chosen Machine. */
export function useSetupPlacementMenu(props: Readonly<{
    placement: PlacementPreference;
    inheritedLabel: string;
    serverId: string | null;
    /** Someone is at the composer to answer "Always ask" (a Preset). A held `ask` is shown either way. */
    offersAsk: boolean;
    onChange: (placement: PlacementPreference) => void;
    testID: string;
}>): Pick<DropdownMenuProps, 'items' | 'selectedId' | 'onSelect'> & Readonly<{ label: string; missing: boolean }> {
    const { onChange, serverId } = props;
    const { placement } = props;
    const selectedId = readPlacementSelection(placement);
    const fixed = fixedOf(placement)?.fixed ?? null;
    const machine = useServerScopedMachine(fixed?.serverId ?? null, fixed?.machineId ?? null);
    const missing = useSetupPlacementMachineMissing(placement) && !machine;
    const items = [
        { id: NONE, title: props.inheritedLabel },
        { id: AUTOMATIC, title: t('profiles.launchPlacement.automatic') },
        ...(props.offersAsk || selectedId === ASK ? [{ id: ASK, title: t('profiles.launchPlacement.ask') }] : []),
        { id: MANAGED, title: t('newSession.folder.noFolder') },
        ...(fixed ? [{ id: FIXED, title: missing ? t('machine.removedMachine')
            : machine ? getMachineDisplayName(machine) ?? fixed.machineId : t('common.loading') }] : []),
        ...(serverId ? [{ id: CHOOSE_MACHINE, title: t('settingsPlugins.targetSelection.chooseMachine') }] : []),
    ].map(item => ({ ...item, testID: `${props.testID}:${item.id}` }));
    const chooseMachine = async (homeId: string, selection?: DropdownMenuSelection) => {
        const { presentSessionServerStartDraftMachineSelection } = await import('@/components/sessions/new/serverStartDraftMachineSelection');
        const target = await presentSessionServerStartDraftMachineSelection(homeId, selection?.anchor).result;
        // The picker also returns the Machine's name; a Setup keeps only which Machine it is.
        if (target) onChange({ fixed: { serverId: target.serverId, machineId: target.machineId } });
    };
    return {
        items, selectedId, missing,
        label: items.find(item => item.id === selectedId)?.title ?? props.inheritedLabel,
        onSelect: (id, selection) => {
            if (id === CHOOSE_MACHINE) fireAndForget(chooseMachine(serverId!, selection), { tag: 'useSetupPlacementMenu.chooseMachine' });
            else onChange(nextPlacement(id, placement));
        },
    };
}

export function SlimProfilePlacementFields(props: Readonly<{
    serverId: string | null;
    placement: PlacementPreference;
    folderChanged?: boolean;
    checkout: CheckoutPreference;
    onPlacementChange: (value: PlacementPreference) => void;
    onCheckoutChange: (value: CheckoutPreference) => void;
}>) {
    const [placementOpen, setPlacementOpen] = React.useState(false);
    const [checkoutOpen, setCheckoutOpen] = React.useState(false);
    const { label: _label, missing, ...placementMenu } = useSetupPlacementMenu({
        placement: props.placement, inheritedLabel: t('profilesPage.usesDefaults'), serverId: props.serverId,
        offersAsk: true, onChange: props.onPlacementChange, testID: 'profile-slim-placement',
    });
    const pinned = fixedOf(props.placement);
    const directory = resolveLaunchProfilePlacementDirectoryIntentV1(props.placement);
    const folderNote = props.folderChanged ? t('profilesPage.folderChangedInNewSession') : undefined;

    return <ItemGroup title={t('profilesPage.placeSection')}>
        <DropdownMenu
            {...placementMenu}
            open={placementOpen}
            onOpenChange={setPlacementOpen}
            variant="selectable"
            showCategoryTitles={false}
            rowKind="item"
            itemTrigger={{
                title: t('machine.machineGroup'),
                subtitle: missing ? t('machine.removedMachine') : pinned ? undefined : folderNote,
                field: { quietValue: placementMenu.selectedId === NONE, invalid: missing },
                showSelectedSubtitle: false,
                itemProps: { testID: 'profile-slim-placement' },
            }}
        />
        {pinned ? <Item
            title={t('profiles.launchPlacement.directory')}
            subtitle={folderNote}
            accessoryLayout="adaptive"
            showChevron={false}
            rightElement={<FieldTextInput
                testID="profile-slim-placement-directory"
                value={directory?.kind === 'path' ? directory.path : ''}
                monospace
                accessibilityLabel={t('profiles.launchPlacement.directory')}
                placeholder={directory?.kind === 'managed' ? t('newSession.folder.noFolder') : t('profiles.launchPlacement.directoryPlaceholder')}
                autoCapitalize="none"
                onChangeText={next => props.onPlacementChange(withPlacementDirectory(props.placement, next))}
            />}
        /> : null}
        <DropdownMenu
            open={checkoutOpen}
            onOpenChange={setCheckoutOpen}
            variant="selectable"
            showCategoryTitles={false}
            rowKind="item"
            selectedId={props.checkout ?? NONE}
            itemTrigger={{
                title: t('profiles.launchCheckout.title'),
                field: { quietValue: props.checkout === undefined },
                showSelectedSubtitle: false,
                itemProps: { testID: 'profile-slim-checkout' },
            }}
            items={[
                { id: NONE, title: t('profilesPage.usesDefaults') },
                { id: 'reuse_workspace', title: t('profiles.launchCheckout.reuseWorkspace') },
                { id: 'create_worktree', title: t('profiles.launchCheckout.createWorktree') },
                { id: 'ask', title: t('profiles.launchCheckout.ask') },
            ]}
            onSelect={id => props.onCheckoutChange(
                id === 'reuse_workspace' || id === 'create_worktree' || id === 'ask' ? id : undefined)}
        />
    </ItemGroup>;
}
