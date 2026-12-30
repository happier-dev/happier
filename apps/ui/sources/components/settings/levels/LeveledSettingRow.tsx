import * as React from 'react';
import { View, type ScrollView } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { LeveledSettingIdV1, LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { LeveledSettingState } from '@/hooks/settings/useLeveledSetting';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import { LeveledSettingSheets, type LeveledSettingSheet } from './LeveledSettingSheets';
import {
    describeLeveledSettingPlace, describeLeveledSettingReturn, describeLeveledSettingSource, describeWhyLeveledSettingCounts,
    type LeveledSettingWords,
} from './leveledSettingWords';

const BACK = 'back';

/**
 * One work setting on one page: its field, one quiet line with whose value counts, and the sheets behind that line.
 * `shared` is a page that sets a value for everybody (the shared Project, a Team): it shows only what stands there.
 */
export function LeveledSettingRow<Id extends LeveledSettingIdV1>(props: Readonly<{
    testID: string; title: string; subtitle: string; shared?: boolean;
    /** What the page calls its Project; the read names only a shared one. */
    projectName?: string;
    state: LeveledSettingState<Id>;
    options: readonly Readonly<{ id: string; value: LeveledSettingValueV1<Id> }>[];
    words: LeveledSettingWords<LeveledSettingValueV1<Id>>;
    /** The first line of the menu where a page lists only what somebody added, like a Preset. */
    takeOutTitle?: string;
    popoverBoundaryRef?: React.RefObject<ScrollView | null>;
}>) {
    const { theme } = useUnistyles();
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [whyOpen, setWhyOpen] = React.useState(false);
    const [bindingOpen, setBindingOpen] = React.useState(false);
    const { state, words, testID, shared = false } = props;
    if (state.status !== 'ready') return <Item testID={testID} title={props.title} subtitle={props.subtitle} subtitleLines={0}
        detail={state.status === 'loading' ? t('common.loading') : t('common.unavailable')} mode="info" showChevron={false} />;

    const { counts, next, own } = state;
    const names = { ...state.names, projectName: state.names.projectName ?? props.projectName };
    const shown = shared ? own.state === 'chosen' ? own.value : undefined
        : counts.status === 'available' ? counts.value : undefined;
    const unreadable = shared ? own.state === 'unreadable' : counts.status !== 'available';
    const detail = shown !== undefined ? words.field(shown) : unreadable ? t('leveledSettings.source.unreadable') : t('leveledSettings.notSet');
    const chosen = own.state === 'chosen' ? own.value : undefined;
    const optionId = (value: LeveledSettingValueV1<Id> | undefined) => value === undefined ? undefined
        : props.options.find(option => words.short(option.value) === words.short(value))?.id;
    const nextWords = next.status === 'available' ? words.short(next.value) : null;
    const backTitle = props.takeOutTitle ?? (shared ? t('leveledSettings.notSet')
        : nextWords ? describeLeveledSettingReturn(next.source, nextWords, names) : t('leveledSettings.notSet'));
    // A value from another release or an Action still shows as the chosen line, though the menu doesn't offer it.
    const extra = chosen !== undefined && optionId(chosen) === undefined ? [{ id: 'own', value: chosen }] : [];
    const options = [...props.options, ...extra];
    const items: DropdownMenuItem[] = [
        ...(own.state === 'unset' ? [] : [{ id: BACK, title: backTitle, ...(shared && !props.takeOutTitle ? { subtitle: t('leveledSettings.everybodyKeepsTheirs') } : {}) }]),
        ...options.map(option => ({ id: option.id, title: words.field(option.value) })),
    ];
    const editable = state.canEdit;
    const { binding } = state;
    const source = shared ? null : unreadable ? t('leveledSettings.source.unreadable') : describeLeveledSettingSource(counts, names);
    const beaten = state.candidates.filter(candidate => candidate.source !== counts.source
        && !(candidate.source === 'default' && 'value' in candidate && shown !== undefined && words.short(candidate.value) === words.short(shown)));
    const sheet = (candidate: LeveledSettingState<Id>['candidates'][number] | null, position: string): LeveledSettingSheet => {
        const from = candidate?.source ?? counts.source;
        const value = candidate ? 'value' in candidate ? candidate.value : undefined : shown;
        return {
            key: position, source: from, place: describeLeveledSettingPlace(from, names),
            value: value === undefined ? t('leveledSettings.source.unreadable') : words.short(value),
            figure: value === undefined ? null : words.figure?.(value) ?? null,
            setAside: from === 'group' && counts.groupConflict,
        };
    };
    const mine = beaten.find(candidate => candidate.source === 'member' || candidate.source === 'personal-project');
    const mineValue = mine && 'value' in mine ? mine.value : undefined;
    const select = (id: string) => {
        setMenuOpen(false);
        if (id === BACK) { state.reset(); return; }
        const option = options.find(candidate => candidate.id === id);
        if (option) state.choose(option.value);
    };

    const bindingLine = (expanded?: boolean) => <>
        <Icon name={binding?.fixed ? 'lock' : 'users'} size={14} color={theme.colors.text.secondary} />
        <Text variant="body" style={styles.sourceText}>{t(binding?.fixed ? 'leveledSettings.binding.fixed' : 'leveledSettings.binding.members')}</Text>
        {expanded === undefined ? null : <Icon name={expanded ? 'caret-up' : 'caret-down'} size={12} color={theme.colors.text.tertiary} />}
    </>;
    const below = !source && !binding && !state.failure ? undefined : (
        <View style={styles.below}>
            {!binding ? null : editable ? <View style={styles.binding}><DropdownMenu
                open={bindingOpen} onOpenChange={setBindingOpen} variant="selectable" search={false} rowKind="item"
                popoverBoundaryRef={props.popoverBoundaryRef} selectedId={binding.fixed ? 'fixed' : 'members'}
                items={[
                    { id: 'members', testID: `${testID}.binding:members`, title: t('leveledSettings.binding.members'), subtitle: t('leveledSettings.binding.membersHint'), checked: !binding.fixed },
                    { id: 'fixed', testID: `${testID}.binding:fixed`, title: t('leveledSettings.binding.fixed'), subtitle: t('leveledSettings.binding.fixedHint'), checked: binding.fixed },
                ]}
                trigger={({ open, toggle }) => <HappierPressable testID={`${testID}.binding`} accessibilityRole="button" expanded={open}
                    disabled={state.saving} onPress={toggle} style={styles.source}>{bindingLine(open)}</HappierPressable>}
                onSelect={chosenId => { setBindingOpen(false); void binding.setFixed(chosenId === 'fixed'); }} /></View>
                : <View testID={`${testID}.binding`} style={styles.source}>{bindingLine()}</View>}
            {source ? <HappierPressable testID={`${testID}.source`} accessibilityRole="button" expanded={whyOpen}
                accessibilityLabel={t('leveledSettings.source.seeWhy', { value: source })} onPress={() => setWhyOpen(open => !open)} style={styles.source}>
                <Icon name={counts.lock ? 'lock' : 'stack'} size={14} color={theme.colors.text.secondary} />
                <Text variant="body" style={styles.sourceText}>{source}</Text>
                <Icon name={whyOpen ? 'caret-up' : 'caret-down'} size={12} color={theme.colors.text.tertiary} />
            </HappierPressable> : null}
            {source && whyOpen ? <View testID={`${testID}.why`} style={styles.why}>
                <LeveledSettingSheets testID={`${testID}.sheets`} locked={!!counts.lock} front={sheet(null, counts.source)}
                    behind={beaten.map((candidate, index) => sheet(candidate, candidate.source === 'group' ? `group-${index}` : candidate.source))} />
                <Text variant="label" style={styles.sentence}>{describeWhyLeveledSettingCounts({
                    counts, names, value: shown === undefined ? null : words.short(shown), sources: beaten.map(candidate => candidate.source),
                })}</Text>
                {editable ? <View style={styles.actions}>
                    {own.state !== 'unset' ? <RoundButton testID={`${testID}.back`} size="small" display="secondary" title={backTitle} disabled={state.saving} onPress={state.reset} />
                        : mineValue !== undefined ? <RoundButton testID={`${testID}.useMine`} size="small" display="secondary" disabled={state.saving}
                            title={describeLeveledSettingReturn('member', words.short(mineValue), names)} onPress={() => state.choose(mineValue)} />
                            : <RoundButton testID={`${testID}.chooseMine`} size="small" display="secondary" title={t('leveledSettings.chooseMine')} onPress={() => setMenuOpen(true)} />}
                </View> : null}
            </View> : null}
            {state.failure ? <SurfaceStateCard testID={`${testID}.failure`} kind="error" size="line"
                title={resolveActionExecutionErrorMessage(state.failure, t('common.saveError'), { closedCodesOnly: true })}
                action={{ label: t('common.retry'), onPress: state.retry }} /> : null}
        </View>
    );

    if (!editable) return <Item testID={testID} title={props.title} subtitle={props.subtitle} subtitleLines={0} detail={detail}
        mode="info" showChevron={false} bottomElement={below} bottomElementOutsidePressable />;
    return <DropdownMenu
        open={menuOpen} onOpenChange={setMenuOpen} variant="selectable" search={false} matchTriggerWidth connectToTrigger rowKind="item"
        popoverBoundaryRef={props.popoverBoundaryRef}
        items={items.map(item => ({ ...item, testID: `${testID}:${item.id}` }))}
        selectedId={(shared ? optionId(chosen) ?? extra[0]?.id : optionId(shown) ?? extra[0]?.id) ?? null}
        itemTrigger={{
            title: props.title, subtitle: props.subtitle, showSelectedSubtitle: false, detailFormatter: () => detail,
            field: {
                secondary: !shared && counts.source === 'default' && !unreadable ? t('common.default') : null,
                quietValue: shown === undefined, invalid: unreadable,
            },
            itemProps: { testID, subtitleLines: 0, disabled: state.saving, bottomElement: below, bottomElementOutsidePressable: true },
        }}
        onSelect={select} />;
}

const styles = StyleSheet.create((theme) => ({
    below: { gap: theme.space.s12 },
    source: { alignSelf: 'flex-end', flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minHeight: 24, paddingHorizontal: theme.space.s6, borderRadius: theme.borderRadius.sm },
    sourceText: { color: theme.colors.text.secondary },
    binding: { alignSelf: 'flex-end' },
    why: { gap: theme.space.s12, paddingTop: theme.space.s4, paddingBottom: theme.space.s12 },
    sentence: { color: theme.colors.text.primary, maxWidth: 620 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
}));
