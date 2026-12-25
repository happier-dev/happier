import * as React from 'react';
import { Switch, View } from 'react-native';
import {
    SESSION_ROW_LAYOUT_LANES,
    SESSION_ROW_LAYOUT_PRESETS,
    type SessionListIdentityDisplay,
    type SessionRowCustomLayout,
} from '@happier-dev/protocol/account/settings/accountSettings';
import { HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { useUnistyles } from 'react-native-unistyles';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SelectionListFilterChip } from '@/components/ui/selectionList/SelectionListFilterChips';
import { Text } from '@/components/ui/text/Text';
import { buildPlacementReorderBinding } from '@/components/ui/navigation/placementReorderBinding';
import { EntityFlatReorderList, EntityFlatReorderRow } from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import { useSessionRowDisplay } from '@/components/ui/lists/collection/useCollectionDisplayOptions';
import { COLLECTION_DISPLAY_SETTING_ANCHOR, resolveSessionRowLayout } from '@/components/ui/lists/collection/collectionDisplaySettings';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal, type CustomModalChromeConfig, type CustomModalInjectedProps } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { resolveSessionListIdentityItems } from '../sessionListViewOptionsPresentation';
import { useSaveSessionRowDisplay } from '../useSessionListViewOptionWriter';
import { SessionRowLayoutDraftPreview } from './SessionRowLayoutDraftPreview';
import { SESSION_ROW_SLOT_ICONS, SESSION_ROW_SLOT_LABELS, SessionRowLayoutPreview } from './SessionRowLayoutPreview';

type Lane = typeof SESSION_ROW_LAYOUT_LANES[number];
type Preset = typeof SESSION_ROW_LAYOUT_PRESETS[number] | 'custom';
const PRESET_CHOICES: readonly Preset[] = [...SESSION_ROW_LAYOUT_PRESETS, 'custom'];
type ScopeLifetime = ReturnType<typeof captureActiveServerAccountScopeLifetime>;

const moveSlot = (layout: SessionRowCustomLayout, from: Lane, index: number, to: Lane): SessionRowCustomLayout => {
    const slot = layout[from][index];
    if (!slot || slot === 'title' || from === to || (to === 'hidden' && slot === 'spacer')) return layout;
    return { ...layout, [from]: layout[from].filter((_, i) => i !== index), [to]: [...layout[to], slot] };
};

export function SessionRowLayoutEditor(props: CustomModalInjectedProps & Readonly<{ lifetime: ScopeLifetime }>) {
    const { rowLayout, mark, words } = useSessionRowDisplay();
    const [opened] = React.useState({ rowLayout, mark, words });
    const [draft, setDraft] = React.useState(rowLayout);
    const [draftMark, setMark] = React.useState(mark);
    const [draftWords, setWords] = React.useState(words);
    const [saving, setSaving] = React.useState(false);
    const saveRowDisplay = useSaveSessionRowDisplay();
    const scope = props.lifetime?.scope ?? null;
    React.useEffect(() => {
        const subscription = props.lifetime?.onRetire(props.onClose);
        return () => subscription?.dispose();
    }, [props.lifetime, props.onClose]);
    const { theme } = useUnistyles();
    const lanes = React.useMemo(() => resolveSessionRowLayout(draft), [draft]);
    const edit = (custom: SessionRowCustomLayout) => setDraft({ preset: 'custom', custom });
    // The layout changes what the list looks like, so each choice is the real row at static props (DESIGN.md visual
    // pickers): the presets as they are, Custom as the person's own lanes, live while they edit them below.
    const customLayout = draft.custom ?? lanes;
    const presetOptions = React.useMemo(() => PRESET_CHOICES.map(id => ({
        id, title: t(`sessionRowLayout.${id}`),
        preview: <SessionRowLayoutPreview layout={id === 'custom' ? { preset: 'custom', custom: customLayout } : { preset: id }}
            mark={draftMark} words={draftWords} />,
    })), [customLayout, draftMark, draftWords]);

    const done = useEventCallback(async () => {
        if (saving) return;
        if (!props.lifetime?.isCurrent()) {
            props.onClose();
            return;
        }
        setSaving(true);
        try {
            const layoutEdit = draft === opened.rowLayout ? {} : { rowLayout: draft };
            const patch = {
                ...layoutEdit,
                ...(draftMark === opened.mark ? {} : { mark: draftMark }),
                ...(draftWords === opened.words ? {} : { words: draftWords }),
            };
            if (Object.keys(patch).length === 0 || await saveRowDisplay(patch)) props.onClose();
        } finally {
            setSaving(false);
        }
    });
    // Everything this dialog sets goes back; the person's own lanes stay behind Custom.
    const reset = useEventCallback(() => {
        setDraft(current => ({ ...current, preset: 'calm' }));
        setMark(settingsDefaults.sessionListIdentityDisplay);
        setWords(settingsDefaults.sessionListStatusWords);
    });
    // One primary: Done closes the dialog on the card's pinned footer; Reset stays secondary on the other edge, and
    // the card's close control is the way out without saving (no third Cancel button repeating it).
    const { setChrome } = props;
    React.useEffect(() => {
        setChrome?.({ ...SESSION_ROW_LAYOUT_CHROME, footer: <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <RoundButton testID="session-row-layout-reset" display="secondary" size="small" title={t('common.reset')} onPress={reset} />
            <RoundButton testID="session-row-layout-done" size="small" title={t('common.done')} loading={saving} onPress={() => { void done(); }} />
        </View> });
    }, [done, reset, saving, setChrome]);
    return (
        <ItemList presentation="page" keyboardShouldPersistTaps="handled" testID="session-row-layout-editor">
            <ItemGroup>
                <SessionRowLayoutDraftPreview layout={draft} mark={draftMark} words={draftWords} />
                <SectionContentRow>
                    <SelectionTiles<Preset>
                        variant="visual"
                        tileSizing="fill"
                        // A tile is as wide as a Sessions column, so the row it pictures reads whole instead of cut to its first word.
                        minimumTileWidth={HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX}
                        maximumColumns={2}
                        previewAspectRatio={SESSION_ROW_PRESET_PREVIEW_ASPECT_RATIO}
                        accessibilityLabel={t('sessionRowLayout.preset')}
                        testIdPrefix="session-row-layout-preset"
                        value={draft.preset}
                        onChange={preset => preset && setDraft(current => ({
                            ...current, preset,
                            ...(preset === 'custom' ? { custom: current.custom ?? resolveSessionRowLayout(current) } : {}),
                        }))}
                        options={presetOptions}
                    />
                </SectionContentRow>
                <SegmentedChoiceItem
                    title={t('settingsSession.sessionList.leadingMarkTitle')}
                    value={draftMark}
                    options={resolveSessionListIdentityItems().map(item => ({
                        id: item.id.slice('identity:'.length) as SessionListIdentityDisplay, label: item.title,
                    }))}
                    onChange={setMark}
                />
                <Item title={t('settingsSession.sessionList.statusWordsTitle')}
                    rightElement={<Switch value={draftWords} onValueChange={setWords} />} />
            </ItemGroup>
            {draft.preset === 'custom' ? <ItemGroup title={t('sessionRowLayout.arrange')} description={t('sessionRowLayout.arrangeDescription')}>
                {/* Each line is a lane of compact chips, read the way the row reads them: drag a chip along its line to
                    reorder it; press it to move it to another line (the keyboard and screen-reader path too). */}
                <SectionContentRow>
                    <View style={{ gap: theme.space.s4 }}>
                        {SESSION_ROW_LAYOUT_LANES.map(lane => <SessionRowLayoutLane key={lane} lane={lane} lanes={lanes} scope={scope} onEdit={edit} />)}
                    </View>
                </SectionContentRow>
                <Item title={t('sessionRowLayout.keepLines')}
                    rightElement={<Switch value={lanes.keepLines} onValueChange={keepLines => edit({ ...lanes, keepLines })} />} />
                <SegmentedChoiceItem title={t('sessionRowLayout.slotStatus')} value={lanes.statusForm ?? 'default'}
                    options={(['default', 'hideAge', 'hideDecoration'] as const).map(id => ({ id, label: t(`sessionRowLayout.${id}`) }))}
                    onChange={statusForm => edit({ ...lanes, statusForm })} />
            </ItemGroup> : null}
        </ItemList>
    );
}

const LANE_LABEL_STYLE = { flexShrink: 0 } as const;
/** A tile's preview is a column wide and holds up to three lines of row: wide and short, like the row itself. */
const SESSION_ROW_PRESET_PREVIEW_ASPECT_RATIO = 4.4;

/** One line of the row as a lane of chips: the slots it holds, in order, and a spacer to push what follows to the end. */
function SessionRowLayoutLane(props: Readonly<{
    lane: Lane;
    lanes: SessionRowCustomLayout;
    scope: NonNullable<ScopeLifetime>['scope'] | null;
    onEdit: (custom: SessionRowCustomLayout) => void;
}>) {
    const { theme } = useUnistyles();
    const { lane, lanes, onEdit } = props;
    const stacked = useViewportClass() === 'compact';
    const items = lanes[lane].map((slot, index) => ({ id: slot === 'spacer' ? `${slot}:${index}` : slot, slot, title: t(SESSION_ROW_SLOT_LABELS[slot]) }));
    const hidden = lane === 'hidden';
    const orderedIds = items.map(item => item.id);
    const binding = buildPlacementReorderBinding({
        scope: props.scope, dragSurfaceId: `session-row-layout:${lane}`, items, orderedIds,
        moveIdsOf: () => orderedIds,
        preferences: { orderedIds, placements: {} },
        setting: {
            anchor: COLLECTION_DISPLAY_SETTING_ANCHOR,
            valueOf: preferences => ({ orderedIds: [...preferences.orderedIds] }),
            read: value => value && typeof value === 'object' && 'orderedIds' in value
                && Array.isArray(value.orderedIds) && value.orderedIds.every(id => typeof id === 'string')
                ? { orderedIds: value.orderedIds, placements: {} } : null,
        },
        onChange: preferences => onEdit({
            ...lanes,
            [lane]: preferences.orderedIds.flatMap(id => {
                const slot = lanes[lane][orderedIds.indexOf(id)];
                return slot === undefined ? [] : [slot];
            }),
        }),
    });
    const laneLabel = t(`sessionRowLayout.${lane}`);
    const placeOptions = (index: number) => SESSION_ROW_LAYOUT_LANES
        .filter(id => lanes[lane][index] !== 'spacer' || id !== 'hidden')
        .map(id => ({ id, label: t(`sessionRowLayout.${id}`), disabled: lanes[lane][index] === 'title' && id !== 'top' }));
    // A phone has no room for a label column beside the chips: the line's name sits above its track instead.
    return <View style={stacked ? { gap: theme.space.s4 } : { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 }}>
        <Text variant="meta" style={[LANE_LABEL_STYLE, stacked ? null : { minWidth: theme.space.s48 }, { color: theme.colors.text.secondary }]}>{laneLabel}</Text>
        {/* The lines are quiet tracks; Hidden is the pool beside them: an open, dashed outline with nothing filling it. */}
        <View style={[{ flex: stacked ? undefined : 1, minWidth: 0, borderRadius: theme.borderRadius.md, padding: theme.space.s4 },
            hidden ? { borderWidth: 1, borderStyle: 'dashed', borderColor: theme.colors.border.default }
                : { backgroundColor: theme.colors.surface.inset }]}>
            <EntityFlatReorderList binding={binding} axis="horizontal" alwaysOrganizing testID={`session-row-lane-${lane}`}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s4 }}>
                    {items.map((item, index) => <EntityFlatReorderRow key={item.id} id={item.id}>
                        {({ renderHandle }) => <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                            {/* The grip drags the chip along its line; the Hidden set has no order to keep. Pressing the
                                chip places it on another line. Beside the chip, never inside it: one control per press. */}
                            {lane !== 'hidden' ? renderHandle(`session-row-grip-${item.id}`) : null}
                            <SelectionListFilterChip filter={{
                            id: `session-row-slot:${item.id}`, testID: `session-row-move-${item.id}`,
                            label: item.title, valueLabel: item.title, muted: hidden,
                            icon: <Icon name={SESSION_ROW_SLOT_ICONS[item.slot]} size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />,
                            options: lanes[lane][index] === 'spacer'
                                ? [...placeOptions(index), { id: 'remove', label: t('common.remove') }] : placeOptions(index),
                            selectedId: lane,
                            onChange: next => onEdit(next === 'remove'
                                ? { ...lanes, [lane]: lanes[lane].filter((_, position) => position !== index) }
                                : moveSlot(lanes, lane, index, next as Lane)),
                        }} />
                        </View>}
                    </EntityFlatReorderRow>)}
                    {lane !== 'hidden' ? <SelectionListFilterChip filter={{
                        id: `session-row-add-spacer:${lane}`, testID: `session-row-add-spacer-${lane}`,
                        label: t('common.add'), valueLabel: t('sessionRowLayout.slotSpacer'), muted: true,
                        icon: <Icon name="plus" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />,
                        onPress: () => onEdit({ ...lanes, [lane]: [...lanes[lane], 'spacer'] }),
                    }} /> : null}
                </View>
            </EntityFlatReorderList>
        </View>
    </View>;
}

// The editor previews rows at a real list's width, so it takes the large dialog the other customizers take. It is as
// tall as what it shows (the presets alone, or Custom's lanes) up to the window, then its body scrolls.
const SESSION_ROW_LAYOUT_CHROME = {
    kind: 'card', phonePresentation: 'sheet', scrollHost: 'bounded', dimensions: { size: 'lg' },
} as const satisfies CustomModalChromeConfig;

export function showSessionRowLayoutEditor() {
    Modal.show({
        component: SessionRowLayoutEditor,
        props: { lifetime: captureActiveServerAccountScopeLifetime() },
        chrome: { ...SESSION_ROW_LAYOUT_CHROME, title: t('sessionRowLayout.title'), subtitle: t('sessionRowLayout.description') },
    });
}
