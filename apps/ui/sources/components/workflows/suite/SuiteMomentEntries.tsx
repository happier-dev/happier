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
import { workflowBlockCardName } from '@/sync/domains/workflows/workflowBlockLabel';
import { moveSuiteMomentStep, removeSuiteMomentStep, type SuiteMoment, type SuiteStartingState } from '@/sync/domains/workflows/workflowSuiteStartingState';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';

import { describeMomentStep, momentLabel, momentStepGlyph } from './suiteStartingStatePresentation';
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
    onOpenStep?: (blockId: string) => void;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const { moment, state, target } = props;
    const [openMenu, setOpenMenu] = React.useState<string | null>(null);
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
                const name = workflowBlockCardName(block);
                const issue = props.issues?.get(block.id);
                const kind = describeMomentStep(block, name);
                const items: DropdownMenuItem[] = held ? props.onOpenStep ? [{ id: 'open', title: t('common.open') }] : [] : [
                    ...(index > 0 ? [{ id: 'up', title: t('workflowSuites.start.moveUp'), category: 'order' }] : []),
                    ...(index < steps.length - 1 ? [{ id: 'down', title: t('workflowSuites.start.moveDown'), category: 'order' }] : []),
                    ...(props.testId === undefined ? state.availableMoments : []).filter(known => known !== moment).map(known => ({ id: known, title: t('workflowSuites.start.moveTo', { moment: momentLabel(known) }), category: 'moment' })),
                    { id: 'remove', title: t('common.remove'), destructive: true, category: 'remove' },
                ];
                const words = (
                    <>
                        <Icon name={momentStepGlyph(block)} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                        <View style={styles.words}>
                            <Text variant="body" style={styles.name}>{name}</Text>
                            {issue ? <Text variant="body" style={styles.issue}>{issue}</Text> : kind ? <Text variant="body" style={styles.kind}>{kind}</Text> : null}
                        </View>
                    </>
                );
                const menu = !props.editable || items.length === 0 ? null : (
                    <DropdownMenu testID={`${testID}-actions`} open={openMenu === block.id} onOpenChange={open => setOpenMenu(open ? block.id : null)} items={items} separateCategories {...(held ? { footerNote: { icon: 'database', text: t('workflowSuites.start.heldByBranch') } as const } : {})}
                        matchTriggerWidth={false} popoverAnchorAlign="end" popoverPhonePresentation="sheet" popoverAccessibilityLabel={t('workflowSuites.start.stepMenu', { name })}
                        onSelect={id => { setOpenMenu(null); act(block.id, id); }}
                        trigger={({ open, toggle }) => (
                            <IconButton testID={`${testID}-menu`} iconName="dots-three" iconSize={MENU_GLYPH_PX} variant="plain" accessibilityRole="button" onPress={toggle} expanded={open} hasPopup="menu"
                                accessibilityLabel={t('workflowSuites.start.stepMenu', { name })} />
                        )} />
                );
                const line = (
                    <EntryLine testID={testID} menu={menu} menuOpen={openMenu === block.id}>
                        {props.onOpenStep ? (
                            <HappierPressable testID={`${testID}-open`} accessibilityRole="button" accessibilityLabel={[name, issue ?? kind].filter(Boolean).join('. ')} onPress={() => props.onOpenStep?.(block.id)} dataSet={{ entityDragBody: 'true' }}
                                style={state => [styles.open, (state as { hovered?: boolean }).hovered ? styles.over : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
                                {words}
                            </HappierPressable>
                        ) : <View style={styles.open}>{words}</View>}
                    </EntryLine>
                );
                return held || props.testId !== undefined ? <React.Fragment key={block.id}>{line}</React.Fragment>
                    : <EntityFlatReorderRow key={block.id} id={block.id}>{() => line}</EntityFlatReorderRow>;
            })}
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
    kind: { color: theme.colors.text.secondary, flexShrink: 1 },
    issue: { color: theme.colors.state.danger.textForeground, flexShrink: 1 },
}));
