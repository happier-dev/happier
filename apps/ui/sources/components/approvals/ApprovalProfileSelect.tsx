import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildApprovalProfileSettingsRoute } from '@/components/settings/actions/approvalProfileSettingsRoute';
import { showNewApprovalProfile } from '@/components/settings/actions/profile/NewApprovalProfileModal';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldValueText } from '@/components/ui/forms/FieldValueText';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SessionAuthoringFieldSelectTrigger } from '@/components/sessions/authoring/controls/SessionAuthoringFieldSelectTrigger';
import { SessionAuthoringChipTrigger } from '@/components/sessions/authoring/controls/SessionAuthoringChipTrigger';
import type { useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { parseApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions';

import { approvalProfileTitle, builtInApprovalProfileTitle } from './builtInApprovalProfileTitle';

export const APPROVAL_PROFILE_ACCOUNT_OPTION_ID = 'account_settings';
export const APPROVAL_PROFILE_INHERIT_OPTION_ID = 'inherit';
export const APPROVAL_PROFILE_NONE_OPTION_ID = 'none';
/** The rows after the choices: open the chosen profile, or make a new one and choose it. */
const EDIT_CHOSEN_ID = '__edit_profile';
const NEW_PROFILE_ID = '__new_profile';

/**
 * `session`: a stored Session profile; null uses your approval settings. `draft`: absent inherits at creation.
 * `machine`: a Machine's default for new Sessions; null uses your approval settings.
 * `default`: a Team, Group or project default; absent inherits the layer above, null deliberately sets no profile.
 */
export type ApprovalProfileChoiceMode = 'session' | 'draft' | 'machine' | 'default';

/** The words of a `default` choice's first two rows; the host owns whose default is inherited. */
export type ApprovalProfileDefaultChoices = Readonly<{
    inherit: Readonly<{ title: string; subtitle?: string; detail: string }>;
    none: Readonly<{ title: string; subtitle?: string }>;
}>;

/** The Machine a new or running Session belongs to and the profile it defaults to; null when no Machine is known yet. */
export type ApprovalProfileMachineDefault = Readonly<{ profile: Pick<ApprovalProfileV1, 'id' | 'name'> | null }> | null;

type Choice =
    | Readonly<{ mode: 'session'; value: string | null | undefined; onChange: (value: string | null) => void }>
    | Readonly<{ mode: 'draft'; value: string | null | undefined; onChange: (value: string | null | undefined) => void }>
    | Readonly<{ mode: 'machine'; value: string | null; onChange: (value: string | null) => void }>
    | Readonly<{ mode: 'default'; value: string | null | undefined; onChange: (value: string | null | undefined) => void;
        defaultChoices: ApprovalProfileDefaultChoices }>;

/**
 * The one approval-profile choice list: the field's menu, the composer chip and the Machine row offer the same rows.
 * Given the current choice, it marks that row checked, so every menu showing the list says which one is chosen.
 */
export function buildApprovalProfileChoices(mode: ApprovalProfileChoiceMode, profiles: readonly Pick<ApprovalProfileV1, 'id' | 'name'>[],
    testID: string, machineDefault: ApprovalProfileMachineDefault = null, defaultChoices?: ApprovalProfileDefaultChoices,
    selectedId?: string | null): DropdownMenuItem[] {
    const result: DropdownMenuItem[] = [];
    if (mode === 'default') {
        if (!defaultChoices) throw new Error('A default approval profile choice needs its inherit and None rows');
        result.push({ id: APPROVAL_PROFILE_INHERIT_OPTION_ID, testID: `${testID}:${APPROVAL_PROFILE_INHERIT_OPTION_ID}`,
            title: defaultChoices.inherit.title, subtitle: defaultChoices.inherit.subtitle });
        result.push({ id: APPROVAL_PROFILE_NONE_OPTION_ID, testID: `${testID}:${APPROVAL_PROFILE_NONE_OPTION_ID}`,
            title: defaultChoices.none.title, subtitle: defaultChoices.none.subtitle });
    } else {
        if (mode === 'draft') result.push({ id: APPROVAL_PROFILE_INHERIT_OPTION_ID,
            testID: `${testID}:${APPROVAL_PROFILE_INHERIT_OPTION_ID}`, title: t('common.default') });
        result.push({ id: APPROVAL_PROFILE_ACCOUNT_OPTION_ID, testID: `${testID}:${APPROVAL_PROFILE_ACCOUNT_OPTION_ID}`,
            title: t('workflows.triggers.guided.profile.applies.yourSettings') });
    }
    const builtInTitle = builtInApprovalProfileTitle(selectedId);
    const choices = selectedId && builtInTitle && !profiles.some(profile => profile.id === selectedId)
        ? [...profiles, { id: selectedId, name: builtInTitle }] : profiles;
    for (const profile of choices) {
        const name = builtInApprovalProfileTitle(profile.id) ?? profile.name;
        const title = machineDefault?.profile?.id === profile.id
            ? t('workflows.triggers.guided.profile.machineDefaultNamed', { profile: name }) : name;
        result.push({ id: profile.id, testID: `${testID}:${profile.id}`, title });
    }
    return selectedId == null ? result : result.map((choice) => ({ ...choice, checked: choice.id === selectedId }));
}

/** The choice row a stored or authored value selects. */
export function approvalProfileChoiceId(mode: ApprovalProfileChoiceMode, value: string | null | undefined): string {
    if (typeof value === 'string') return value;
    if (mode === 'default') return value === null ? APPROVAL_PROFILE_NONE_OPTION_ID : APPROVAL_PROFILE_INHERIT_OPTION_ID;
    if (mode === 'draft' && value === undefined) return APPROVAL_PROFILE_INHERIT_OPTION_ID;
    return APPROVAL_PROFILE_ACCOUNT_OPTION_ID;
}

/** An omitted draft value inherits. An explicit null uses your approval settings. */
export function approvalProfileChoiceValue(id: string): string | null | undefined {
    if (id === APPROVAL_PROFILE_INHERIT_OPTION_ID) return undefined;
    return id === APPROVAL_PROFILE_ACCOUNT_OPTION_ID
        || id === APPROVAL_PROFILE_NONE_OPTION_ID ? null : id;
}

/** The chosen row's words, for a sentence that names the current choice ("Changed elsewhere to …"). */
export function approvalProfileChoiceTitle(mode: ApprovalProfileChoiceMode, value: string | null | undefined,
    profiles: readonly Pick<ApprovalProfileV1, 'id' | 'name'>[], machineDefault: ApprovalProfileMachineDefault = null,
    defaultChoices?: ApprovalProfileDefaultChoices): string {
    const id = approvalProfileChoiceId(mode, value);
    if (id === APPROVAL_PROFILE_INHERIT_OPTION_ID && defaultChoices) return defaultChoices.inherit.detail;
    return buildApprovalProfileChoices(mode, profiles, '', machineDefault, defaultChoices, id).find(choice => choice.id === id)?.title
        ?? t('workflows.triggers.guided.profile.deletedName');
}

/**
 * A chip names what applies: the chosen profile or the Machine's own profile. While a new Session follows a
 * Machine with no profile it names its field, as every chip in the row does (QA-SHELL-1114 F3). Where an unset
 * value inherits (a workflow step), the quiet chip names the Machine default it inherits (WF-ACCEPT-1118 item 7).
 */
export function approvalProfileChipLabel(params: Readonly<{
    value: string | null | undefined;
    profiles: readonly Pick<ApprovalProfileV1, 'id' | 'name'>[];
    machineDefault: ApprovalProfileMachineDefault;
    ready: boolean;
    inherited?: boolean;
}>): Readonly<{ label: string; chosen: boolean }> {
    const fieldName = t('workflows.triggers.guided.profile.title');
    if (params.value === null) return { label: t('workflows.triggers.guided.profile.applies.yourSettings'), chosen: true };
    if (params.value === undefined) {
        const profile = params.machineDefault?.profile;
        if (params.inherited === true) return { label: profile
            ? t('workflows.triggers.guided.profile.machineDefaultChip', { profile: profile.name })
            : t('workflows.triggers.guided.profile.machineDefault'), chosen: false };
        return profile ? { label: t('workflows.triggers.guided.profile.machineDefaultChip', { profile: profile.name }), chosen: true }
            : { label: fieldName, chosen: false };
    }
    return { label: approvalProfileTitle(params.value, params.profiles) ?? (params.ready ? t('workflows.triggers.guided.profile.deletedName') : t('common.loading')), chosen: true };
}

/** The profile owner's typed read drives both the picker and its missing-reference warning. */
export function ApprovalProfileSelect(props: Choice & Readonly<{
    testID: string;
    source: Pick<ReturnType<typeof useApprovalProfiles>, 'profiles' | 'ready' | 'unavailable'>
        & Partial<Pick<ReturnType<typeof useApprovalProfiles>, 'profileRows' | 'requestCatalog' | 'displayProfiles' | 'selectedDescriptor' | 'binding'>>;
    machineDefault?: ApprovalProfileMachineDefault;
    disabled?: boolean;
    titleMeta?: React.ReactNode;
    description?: string;
    /**
     * `fields` (default) a labelled field; `chips` the composer chip; `row` a value row among glyph-led rows
     * (Session Info's Setup: glyph, label, current choice, chevron), collapsed until pressed; `selects` the
     * bordered field select of the Session controls' `selects` presentation, naming the choice alone; `values` the
     * same words where they can only be read.
     */
    presentation?: 'chips' | 'fields' | 'row' | 'selects' | 'values';
    /** The leading glyph of the `row` and `fields` presentations, in their section's glyph column. */
    icon?: React.ReactNode;
    /** The fields presentation's control placement: `stacked` under the words (default), or `adaptive` beside them. */
    layout?: 'stacked' | 'adaptive';
    /** An unset value inherits (a workflow step): its chip names the Machine default it inherits, quietly. */
    inherited?: boolean;
    /** A field whose unset value is no choice: these words stand for it, with no row checked. */
    unsetLabel?: string;
    /** A chip's own words, when its host knows that something else applies than the value names. */
    inheritedLabel?: string;
    /** The chip presentation: set for this subject rather than inherited, so it is bordered and names its field. */
    changed?: boolean;
    changedAccessibilityHint?: string;
}>) {
    const [open, setOpen] = React.useState(false);
    const router = useRouter();
    // Edit and New act on the active Account (its settings route and writer), so they show only for that Account's profiles.
    const activeScope = useActiveServerAccountScope();
    const authorsHere = !!props.source.binding && !!activeScope && areServerAccountScopesEqual(props.source.binding.scope, activeScope);
    const machineDefault = props.machineDefault ?? null;
    const displayProfiles = props.source.displayProfiles ?? props.source.profiles;
    const defaultChoices = props.mode === 'default' ? props.defaultChoices : undefined;
    const unsetLabel = props.value === undefined ? props.unsetLabel : undefined;
    const selectedId = unsetLabel === undefined ? approvalProfileChoiceId(props.mode, props.value) : null;
    // Every place a profile is chosen (Machine, Team defaults, Automations, the composer, Sessions, Workflows) can also open
    // the chosen one or make a new one, from this one list.
    const builtIn = builtInApprovalProfileTitle(props.value) !== null;
    const chosen = !builtIn && typeof props.value === 'string' ? displayProfiles.find((profile) => profile.id === props.value) ?? null : null;
    const items = React.useMemo(() => [
        ...buildApprovalProfileChoices(props.mode, displayProfiles, props.testID, machineDefault, defaultChoices, selectedId),
        ...(chosen && authorsHere ? [{ id: EDIT_CHOSEN_ID, testID: `${props.testID}:edit`, title: t('approvalProfilePage.editNamed', { name: chosen.name }) }] : []),
        ...(props.source.ready && authorsHere ? [{ id: NEW_PROFILE_ID, testID: `${props.testID}:new`, title: t('workflows.triggers.guided.profile.add') }] : []),
    ], [props.mode, displayProfiles, props.testID, machineDefault, defaultChoices, selectedId, chosen, props.source.ready, authorsHere]);
    const displayReady = builtIn || props.source.ready || props.source.selectedDescriptor !== undefined;
    const missing = !builtIn && displayReady && typeof props.value === 'string'
        && !displayProfiles.some(profile => profile.id === props.value);
    const disabled = props.disabled === true || (!props.source.ready && !props.source.requestCatalog);
    const select = (id: string) => {
        if (disabled || !props.source.ready) return;
        setOpen(false);
        if (id === EDIT_CHOSEN_ID) {
            const savedId = parseApprovalProfileIdV1(chosen?.id).profileId;
            if (savedId && authorsHere) router.push(buildApprovalProfileSettingsRoute(savedId));
            return;
        }
        if (id === NEW_PROFILE_ID) {
            if (!authorsHere) return;
            showNewApprovalProfile({ profileRows: props.source.profileRows ?? [], onCreated: (_profile, row) => props.onChange(row.id) });
            return;
        }
        const value = approvalProfileChoiceValue(id);
        if (props.mode === 'default' || props.mode === 'draft') props.onChange(value);
        else if (value !== undefined) props.onChange(value);
    };
    const selectAnchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const chip = props.presentation === 'chips' || props.presentation === 'selects' || props.presentation === 'values' ? approvalProfileChipLabel({ value: props.value,
        profiles: displayProfiles, machineDefault, ready: displayReady, ...(props.inherited === true ? { inherited: true } : {}) }) : null;
    const row = props.presentation === 'row';
    const chipLabel = chip === null ? '' : props.inheritedLabel ?? chip.label;
    if (props.presentation === 'values') return <FieldValueText testID={props.testID}>{chipLabel}</FieldValueText>;
    // A chip keeps its own width wherever it is placed; only the field presentation spans its row.
    return <View style={chip ? styles.chipHost : undefined}>
        <DropdownMenu testID={props.testID} open={open}
            onOpenChange={next => {
                if (disabled) return;
                setOpen(next);
                if (next && props.source.requestCatalog) fireAndForget(props.source.requestCatalog(), { tag: 'ApprovalProfileSelect.catalog' });
            }}
            items={items} selectedId={selectedId}
            // A chip names a value; its menu sizes to its choices and hangs from the chip's edge, never clamped to
            // the chip's width (WF-ACCEPT-1118 item 11: "Machine default (Account …" wrapped in 140 px). A field keeps
            // its field's width.
            {...(chip && props.presentation !== 'selects' ? { matchTriggerWidth: false } : {})}
            onSelect={select}
            emptyLabel={t(props.source.unavailable ? 'common.unavailable' : 'common.loading')}
            trigger={chip && props.presentation === 'selects' ? ({ toggle }) => <SessionAuthoringFieldSelectTrigger
                anchorRef={selectAnchorRef} title={t('workflows.triggers.guided.profile.title')} label={chipLabel}
                open={open} disabled={disabled} onPress={toggle} testID={`${props.testID}-select`} />
            // The chip row's one trigger: quiet while inherited, bordered once changed (WF-ACCEPT-1119 item 7).
            : chip ? ({ toggle }) => <SessionAuthoringChipTrigger title={t('workflows.triggers.guided.profile.title')}
                label={chipLabel} changed={props.changed === true}
                // In a set of chips its mark names the field the value belongs to ("Machine default").
                {...(props.icon === undefined ? {} : { leading: props.icon })}
                {...(props.changed === true && props.changedAccessibilityHint !== undefined
                    ? { accessibilityHint: props.changedAccessibilityHint } : {})}
                open={open} disabled={disabled} onPress={toggle} testID={`${props.testID}-chip`} /> : row ? ({ toggle }) => <Item testID={`${props.testID}-row`}
                title={t('workflows.triggers.guided.profile.title')} icon={props.icon}
                // Keep the profile's short name beside the field label.
                detail={displayReady || typeof props.value !== 'string'
                    ? approvalProfileChoiceTitle(props.mode, props.value, displayProfiles, null, defaultChoices)
                    : t(props.source.unavailable ? 'common.unavailable' : 'common.loading')}
                disabled={disabled} onPress={toggle} /> : undefined}
            itemTrigger={chip || row ? undefined : { title: t('workflows.triggers.guided.profile.title'),
                ...(props.icon === undefined ? {} : { icon: props.icon }),
                subtitle: props.description ?? t('workflows.triggers.guided.profile.description'),
                showSelectedSubtitle: false,
                ...(missing ? { detailFormatter: () => t('workflows.triggers.guided.profile.deletedName'), field: { invalid: true } }
                    : unsetLabel !== undefined ? { detailFormatter: () => unsetLabel }
                    // An inherited default shows what applies, not the row's "Use …" wording.
                    : defaultChoices ? { detailFormatter: (item: DropdownMenuItem | null) => item?.id === APPROVAL_PROFILE_INHERIT_OPTION_ID
                        ? defaultChoices.inherit.detail : item?.title ?? null } : {}),
                itemProps: { disabled, subtitleLines: 0, accessoryLayout: props.layout ?? 'stacked', titleMeta: props.titleMeta } }} />
        {missing ? <SurfaceFreshnessLine testID={`${props.testID}-missing`} tone="warning"
            reason={t('workflows.triggers.guided.profile.missing')} /> : null}
        {props.source.unavailable ? <SurfaceFreshnessLine testID={`${props.testID}-unavailable`}
            reason={t('common.unavailable')} /> : null}
    </View>;
}

const styles = StyleSheet.create({
    chipHost: {
        alignSelf: 'flex-start',
        // The chip keeps its own width even when the missing-profile line beneath it is wider.
        alignItems: 'flex-start',
        maxWidth: '100%',
    },
});
