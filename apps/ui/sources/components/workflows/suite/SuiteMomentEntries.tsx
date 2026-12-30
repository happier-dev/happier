import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { RowActionRevealSlot } from '@/components/ui/lists/RowActionRevealSlot';
import { Text } from '@/components/ui/text/Text';
import { EntityFlatReorderRow } from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import { Typography } from '@/constants/Typography';
import { useRowActionHoverHost } from '@/components/sessions/transcript/messageActions/rowActionRevealHost';
import { moveSuiteMomentStep, readSuiteCommand, removeSuiteMomentStep, setSuiteCommand, type SuiteMoment, type SuiteStartingState } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';

import { SuiteCommandField } from './SuiteCommandField';
import { describeMomentStep, momentLabel, momentStepGlyph, momentStepName } from './suiteStartingStatePresentation';
import type { SuiteSheetTarget } from './SuiteSheet';

const MENU_GLYPH_PX = 18;

/** One step's line; its ⋯ waits for the pointer or the keyboard where there is one, and stays in sight under a finger. */
function EntryLine(props: Readonly<{ testID: string; menu: React.ReactNode; menuOpen: boolean; children: React.ReactNode }>): React.ReactElement {
    const hover = useRowActionHoverHost();
    const pointer = useHoverCapablePrimaryPointer();
    const phone = useDeviceType() === 'phone';
    return (
        <View testID={props.testID} style={[styles.entry, phone ? styles.entryPhone : null]} {...hover.hoverProps}>
            {props.children}
            {props.menu ? <RowActionRevealSlot revealed={!pointer || hover.isHovered || props.menuOpen}>{props.menu}</RowActionRevealSlot> : null}
        </View>
    );
}

/** What runs at one moment, in order; each step opens itself and can be moved or taken out from its ⋯. */
export function SuiteMomentEntries(props: Readonly<{
    target: SuiteSheetTarget;
    state: SuiteStartingState;
    moment: SuiteMoment;
    /** Only what runs with this one test. */
    testId?: string;
    editable: boolean;
    /** What a step still needs, by its id. */
    issues?: ReadonlyMap<string, string>;
    /** What a step is right now ("Ready at localhost:5173", "4 steps"), by its id. */
    facts?: ReadonlyMap<string, string>;
    onOpenStep?: (blockId: string) => void;
    /** A command is being typed at the end of this moment. */
    typing?: (command: string | null, byKey: boolean) => void;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const { moment, state, target } = props;
    const [openMenu, setOpenMenu] = React.useState<string | null>(null);
    const [retyping, setRetyping] = React.useState<string | null>(null);
    const retyped = React.useRef<string | null>(null);
    const steps = state.moments.filter(step => step.moment === moment && step.test?.id === props.testId);
    const act = (blockId: string, action: string) => {
        const draft = target.draftStore.get();
        if (action === 'open') return props.onOpenStep?.(blockId);
        const index = steps.findIndex(step => step.block.id === blockId);
        if (action === 'remove') return target.onChange(removeSuiteMomentStep(draft, blockId));
        if (action === 'up' || action === 'down') return target.onChange(moveSuiteMomentStep(draft, blockId, moment, index + (action === 'up' ? -1 : 2)));
        const next = state.availableMoments.find(known => known === action);
        if (next) target.onChange(moveSuiteMomentStep(draft, blockId, next));
    };
    return (
        <View style={styles.entries}>
            {steps.map(({ block, held }, index) => {
                const testID = `${target.testID}-step-${block.id}`;
                const command = readSuiteCommand(block);
                if (retyping === block.id && command !== null) {
                    return <SuiteCommandField key={block.id} testID={`${testID}-command`} initial={command} onDone={(next, byKey) => {
                        retyped.current = byKey ? block.id : null;
                        setRetyping(null);
                        if (next !== null) target.onChange(setSuiteCommand(target.draftStore.get(), block.id, next));
                    }} />;
                }
                const { mono, text: name } = momentStepName(block);
                const issue = props.issues?.get(block.id);
                const kind = props.facts?.get(block.id) ?? describeMomentStep(block, name);
                // A command is typed again where it stands; one of several lines needs its own editor.
                const typed = props.editable && command !== null && !command.includes('\n');
                const press = typed ? () => setRetyping(block.id) : props.onOpenStep && (() => props.onOpenStep?.(block.id));
                const items: DropdownMenuItem[] = held ? props.onOpenStep ? [{ id: 'open', title: t('common.open') }] : [] : [
                    ...(typed && props.onOpenStep ? [{ id: 'open', title: t('common.open'), category: 'open' }] : []),
                    ...(index > 0 ? [{ id: 'up', title: t('workflowSuites.start.moveUp'), category: 'order' }] : []),
                    ...(index < steps.length - 1 ? [{ id: 'down', title: t('workflowSuites.start.moveDown'), category: 'order' }] : []),
                    ...(props.testId === undefined ? state.availableMoments : []).filter(known => known !== moment).map(known => ({ id: known, title: t('workflowSuites.start.moveTo', { moment: momentLabel(known) }), category: 'moment' })),
                    { id: 'remove', title: t('common.remove'), destructive: true, category: 'remove' },
                ];
                const words = (
                    <>
                        <Icon name={momentStepGlyph(block)} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                        <View style={styles.words}>
                            <Text variant="body" numberOfLines={mono ? 2 : undefined} style={mono ? styles.command : styles.name}>{name}</Text>
                            {issue ? <Text variant="body" style={styles.issue}>{issue}</Text> : kind ? <Text testID={`${testID}-fact`} variant="body" numberOfLines={kind === command ? 2 : undefined} style={[styles.kind, kind === command ? styles.mono : null]}>{kind}</Text> : null}
                        </View>
                    </>
                );
                const menu = !props.editable || items.length === 0 ? null : (
                    <DropdownMenu testID={`${testID}-actions`} open={openMenu === block.id} onOpenChange={open => setOpenMenu(open ? block.id : null)} items={items} separateCategories {...(held ? { footerNote: { icon: 'database', text: t(state.data.kind === 'local' ? 'workflowSuites.start.heldByLocal' : 'workflowSuites.start.heldByBranch') } as const } : {})}
                        matchTriggerWidth={false} popoverAnchorAlign="end" popoverPhonePresentation="sheet" popoverAccessibilityLabel={t('workflowSuites.start.stepMenu', { name })}
                        onSelect={id => { setOpenMenu(null); act(block.id, id); }}
                        trigger={({ open, toggle }) => (
                            <IconButton testID={`${testID}-menu`} iconName="dots-three" iconSize={MENU_GLYPH_PX} variant="plain" accessibilityRole="button" onPress={toggle} expanded={open} hasPopup="menu"
                                accessibilityLabel={t('workflowSuites.start.stepMenu', { name })} />
                        )} />
                );
                const line = (
                    <EntryLine testID={testID} menu={menu} menuOpen={openMenu === block.id}>
                        {press ? (
                            <HappierPressable testID={`${testID}-open`} accessibilityRole="button" accessibilityLabel={[name, issue ?? kind].filter(Boolean).join('. ')} onPress={press}
                                controlRef={control => { if (control && retyped.current === block.id) { retyped.current = null; control.focus?.(); } }} dataSet={{ entityDragBody: 'true' }}
                                style={state => [styles.open, (state as { hovered?: boolean }).hovered ? styles.over : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
                                {words}
                            </HappierPressable>
                        ) : <View style={styles.open}>{words}</View>}
                    </EntryLine>
                );
                return held || props.testId !== undefined ? <React.Fragment key={block.id}>{line}</React.Fragment>
                    : <EntityFlatReorderRow key={block.id} id={block.id}>{() => line}</EntityFlatReorderRow>;
            })}
            {props.typing ? <SuiteCommandField testID={`${target.testID}-command`} initial="" onDone={props.typing} /> : null}
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    entries: { alignSelf: 'stretch' },
    entry: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 36 },
    entryPhone: { minHeight: 40 },
    open: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 32,
        marginStart: -theme.space.s8, paddingHorizontal: theme.space.s8, paddingVertical: theme.space.s4, borderRadius: theme.space.s8 },
    over: { backgroundColor: theme.colors.surface.pressedOverlay },
    words: { flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s8 },
    name: { color: theme.colors.text.primary, flexShrink: 1, ...Typography.default('medium') },
    command: { color: theme.colors.text.primary, flexShrink: 1, ...Typography.mono() },
    mono: { ...Typography.mono() },
    kind: { color: theme.colors.text.secondary, flexShrink: 1 },
    issue: { color: theme.colors.state.danger.textForeground, flexShrink: 1 },
}));
