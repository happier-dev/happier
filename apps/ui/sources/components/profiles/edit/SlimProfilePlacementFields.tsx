import * as React from 'react';
import { resolveLaunchProfilePlacementDirectoryIntentV1 } from '@happier-dev/protocol/profiles/launchPreferencesV1';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';

import { TakeOutCross } from '@/components/settings/levels/LeveledSettingRow';
import { DropdownMenu, type DropdownMenuProps, type DropdownMenuSelection } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { useServerMachineRemoved } from '@/sync/domains/machines/useServerMachineRemoved';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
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
    return useServerMachineRemoved(fixed?.serverId, fixed?.machineId);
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
    const missing = useSetupPlacementMachineMissing(placement);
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
        if (!target || (fixed?.machineId === target.machineId
            && areServerProfileIdentifiersEquivalent(fixed.serverId, target.serverId))) return;
        onChange({ fixed: { serverId: target.serverId, machineId: target.machineId } });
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

export function SetupPlacementDirectoryField(props: Readonly<{
    placement: PlacementPreference;
    onChange: (placement: PlacementPreference) => void;
    inputTestID: string;
    icon?: React.ReactNode;
    subtitle?: string;
    placeholder?: string;
}>) {
    if (fixedOf(props.placement) === null) return null;
    const directory = resolveLaunchProfilePlacementDirectoryIntentV1(props.placement);
    const label = t('profiles.launchPlacement.directory');
    return <Item
        title={label}
        icon={props.icon}
        subtitle={props.subtitle}
        accessoryLayout="adaptive"
        showChevron={false}
        rightElement={<FieldTextInput
            testID={props.inputTestID}
            value={directory?.kind === 'path' ? directory.path : ''}
            monospace
            accessibilityLabel={label}
            placeholder={directory?.kind === 'managed' ? t('newSession.folder.noFolder') : props.placeholder ?? t('profiles.launchPlacement.directoryPlaceholder')}
            autoCapitalize="none"
            onChangeText={next => props.onChange(withPlacementDirectory(props.placement, next))}
        />}
    />;
}

export function SlimProfilePlacementFields(props: Readonly<{
    serverId: string | null;
    placement: PlacementPreference;
    folderChanged?: boolean;
    checkout: CheckoutPreference;
    onPlacementChange: (value: PlacementPreference) => void;
    onCheckoutChange: (value: CheckoutPreference) => void;
    /** A Preset lists only what it sets: the Machine with its folder, and the checkout, each once it is set or added. */
    machineShown: boolean;
    checkoutShown: boolean;
    onCheckoutTakeOut: () => void;
    /** A page whose rows stand without glyphs (a new Preset). */
    plain?: boolean;
}>) {
    const [placementOpen, setPlacementOpen] = React.useState(false);
    const { label: _label, missing, ...placementMenu } = useSetupPlacementMenu({
        placement: props.placement, inheritedLabel: t('profilesPage.usesDefaults'), serverId: props.serverId,
        offersAsk: true, onChange: props.onPlacementChange, testID: 'profile-slim-placement',
    });
    const pinned = fixedOf(props.placement);
    const lead = (icon: React.ReactNode) => props.plain ? undefined : icon;
    const folderNote = props.folderChanged ? t('profilesPage.folderChangedInNewSession') : undefined;

    return <ItemGroup title={t('profilesPage.placeSection')}>
        {props.machineShown ? <>
        <DropdownMenu
            {...placementMenu}
            open={placementOpen}
            onOpenChange={setPlacementOpen}
            variant="selectable"
            showCategoryTitles={false}
            rowKind="item"
            itemTrigger={{
                title: t('machine.machineGroup'),
                icon: lead(<Icon name="laptop" />),
                subtitle: missing ? t('machine.removedMachine') : pinned ? undefined : folderNote,
                field: { quietValue: placementMenu.selectedId === NONE, invalid: missing },
                showSelectedSubtitle: false,
                itemProps: { testID: 'profile-slim-placement' },
            }}
        />
        {/* Without a chosen Machine there is no folder row, so the Machine's row is the last and draws no line. */}
        {pinned ? <SetupPlacementDirectoryField placement={props.placement} onChange={props.onPlacementChange}
            icon={lead(<Icon name="folder" />)} subtitle={folderNote} inputTestID="profile-slim-placement-directory" /> : null}
        </> : null}
        {props.checkoutShown ? <SegmentedChoiceItem
            testID="profile-slim-checkout"
            testIDPrefix="profile-slim-checkout"
            icon={lead(<Icon name="git-branch" />)}
            title={t('profiles.launchCheckout.title')}
            titleMeta={<TakeOutCross testID="profile-slim-checkout.takeOut" at="title" name={t('profiles.launchCheckout.title')}
                onPress={props.onCheckoutTakeOut} />}
            options={[
                { id: 'reuse_workspace', label: t('profiles.launchCheckout.reuseWorkspace') },
                { id: 'create_worktree', label: t('profiles.launchCheckout.createWorktree') },
                { id: 'ask', label: t('profiles.launchCheckout.ask') },
            ]}
            value={props.checkout ?? null}
            onChange={props.onCheckoutChange}
        /> : null}
    </ItemGroup>;
}
