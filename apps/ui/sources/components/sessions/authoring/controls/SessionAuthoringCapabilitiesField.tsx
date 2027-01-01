import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { ExistingSessionCapabilityDelta } from '@happier-dev/protocol/sessions/authoring/existingSessionFieldApplication';
import { areSessionCapabilitySelectionsEquivalentV1, SessionCapabilitySelectionV1Schema, setSessionCapabilitySelectionItemV1, type SessionCapabilitySelectionV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';

import type { AgentInputExtraActionChipRenderContext } from '@/components/sessions/agentInput/agentInputContracts';
import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { SessionAuthoringChipDescriptorTrigger, type SessionAuthoringChipHostTrigger } from './SessionAuthoringFieldSelectTrigger';
import { useNewSessionCapabilitiesChip } from '@/components/sessions/capabilities/useSessionCapabilitiesChip';
import { getCapabilitiesActionChipPlacement } from '@/components/sessions/capabilities/createCapabilitiesActionChip';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import type { CapabilityPreviewContext } from '@/sync/domains/capabilities/session/useNewSessionCapabilities';

import type { SessionAuthoringMcpContext } from './sessionAuthoringFieldControls';

/**
 * The controlled "This session gets" selection for an authoring value (workflow default, step override,
 * trigger). The chip, its preview against the exact Machine and folder, and the sheet are the composer's
 * own (`useNewSessionCapabilitiesChip`), so a workflow or trigger edits exactly what New Session edits.
 * This component adapts the controlled value to that draft owner and hosts the chip's content popover,
 * which the composer bar's overlay controller would otherwise own.
 */

/** An omitted or explicit-automatic selection is previewed as the canonical default policy. */
const AUTOMATIC_SELECTION: SessionCapabilitySelectionV1 = SessionCapabilitySelectionV1Schema.parse({});

/**
 * The controlled "This session gets" chip descriptor for an authoring value, through the draft owner. A form hosts
 * it through `SessionAuthoringCapabilitiesField`; a Composer passes it to `AgentInput`, whose overlay owner then
 * hosts its popover.
 */
export function useSessionAuthoringCapabilitiesChip(props: Parameters<typeof useSessionAuthoringCapabilities>[0]) {
    return useSessionAuthoringCapabilities(props).chip;
}

/** The same chip with the read catalog behind it. */
function useSessionAuthoringCapabilities(props: Readonly<{
    agentId: string;
    context: SessionAuthoringMcpContext;
    /** The setup can start on any Machine, so it offers only what the Account carries everywhere. */
    portableOnly?: boolean;
}> & (
    | Readonly<{ value: SessionCapabilitySelectionV1 | null | undefined; onChange: (value: SessionCapabilitySelectionV1) => void; itemEditing?: never }>
    | Readonly<{ value?: never; onChange?: never; itemEditing: Readonly<{
        selections: readonly (SessionCapabilitySelectionV1 | null | undefined)[];
        policyContexts?: readonly CapabilityPreviewContext[];
        deltas?: readonly ExistingSessionCapabilityDelta[];
        onChange: (delta: ExistingSessionCapabilityDelta) => void;
    }> }>
)) {
    const { onChange, itemEditing } = props;
    const currentSelections = itemEditing?.selections;
    const deltas = itemEditing?.deltas;
    const selections = React.useMemo(() => currentSelections?.map(value => {
        const initial = value ?? AUTOMATIC_SELECTION;
        return deltas?.reduce((selection, delta) =>
            setSessionCapabilitySelectionItemV1(selection, delta.kind, delta.id, delta.state), initial) ?? initial;
    }), [currentSelections, deltas]);
    const selection = selections?.[0] ?? props.value ?? AUTOMATIC_SELECTION;
    const onItemChange = itemEditing?.onChange;
    const setItem = React.useCallback((kind: ExistingSessionCapabilityDelta['kind'], id: string, state: ExistingSessionCapabilityDelta['state']) =>
        onItemChange?.({ kind, id, state }), [onItemChange]);
    const items = React.useMemo(() => selections
        ? { bulk: { selections }, setItem } : undefined, [selections, setItem]);
    const selectionRef = React.useRef(selection);
    selectionRef.current = selection;
    // The draft owner's contract is a state setter; a functional update reads the controlled value.
    const setSelection = React.useCallback<React.Dispatch<React.SetStateAction<SessionCapabilitySelectionV1>>>((next) => {
        onChange?.(typeof next === 'function' ? next(selectionRef.current) : next);
    }, [onChange]);

    const { chip, view } = useNewSessionCapabilitiesChip({
        placementId: getCapabilitiesActionChipPlacement({ scoped: true }).id,
        draft: {
            machineId: props.context.machineId,
            directory: props.context.directory,
            agentId: props.agentId,
            portableOnly: props.portableOnly,
            targetServerId: props.context.serverId,
            policyContexts: itemEditing?.policyContexts,
            selection,
            setSelection,
            itemEditing: items,
        },
        machineName: props.context.machineName ?? '',
    });

    return { chip, view };
}

export function SessionAuthoringCapabilitiesField(props: Readonly<{
    agentId: string;
    context: SessionAuthoringMcpContext;
    /** The setup can start on any Machine, so it offers only what the Account carries everywhere. */
    portableOnly?: boolean;
    value: SessionCapabilitySelectionV1 | null | undefined;
    onChange: (value: SessionCapabilitySelectionV1) => void;
    chipRenderContext: AgentInputExtraActionChipRenderContext;
    /** `select`: the bordered field select of the `selects` presentation; the composer chip otherwise. */
    trigger?: SessionAuthoringChipHostTrigger;
    /** What the select says while nothing is chosen here. */
    unsetLabel?: string;
    testID: string;
}>): React.ReactElement {
    const chip = useSessionAuthoringCapabilitiesChip(props);

    const [open, setOpen] = React.useState(false);
    const anchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const renderContext = React.useMemo<AgentInputExtraActionChipRenderContext>(() => ({
        ...props.chipRenderContext,
        chipAnchorRef: anchorRef,
        toggleCollapsedPopover: () => setOpen((current) => !current),
    }), [props.chipRenderContext]);

    return (
        <View testID={props.testID} style={{ alignSelf: props.trigger === 'field' ? 'stretch' : 'flex-start' }}>
            <SessionAuthoringChipDescriptorTrigger chip={chip} renderContext={renderContext} trigger={props.trigger}
                {...(props.value == null && props.unsetLabel !== undefined ? { unsetLabel: props.unsetLabel } : {})}
                anchorRef={anchorRef} open={open} onToggle={() => setOpen((current) => !current)} testID={props.testID} />
            <CapabilitiesPopover chip={chip} open={open} anchorRef={anchorRef} onRequestClose={() => setOpen(false)} />
        </View>
    );
}

/** The chip's own content, hung from the field that opened it. */
function CapabilitiesPopover(props: Readonly<{
    chip: ReturnType<typeof useSessionAuthoringCapabilitiesChip>;
    open: boolean;
    anchorRef: React.RefObject<React.ComponentRef<typeof View> | null>;
    onRequestClose: () => void;
}>) {
    const popover = props.chip.collapsedContentPopover;
    if (popover === undefined) return null;
    return (
        <AgentInputContentPopover
            open={props.open}
            anchorRef={props.anchorRef}
            content={popover.renderContent}
            onRequestClose={props.onRequestClose}
            {...(popover.header === undefined ? {} : { header: popover.header })}
            {...(popover.keyboardShouldPersistTaps === undefined ? {} : { keyboardShouldPersistTaps: popover.keyboardShouldPersistTaps })}
            {...(popover.maxHeightCap === undefined ? {} : { maxHeightCap: popover.maxHeightCap })}
            {...(popover.maxWidthCap === undefined ? {} : { maxWidthCap: popover.maxWidthCap })}
            {...(popover.scrollEnabled === undefined ? {} : { scrollEnabled: popover.scrollEnabled })}
        />
    );
}

/** What a selection changes, by name; a number while the catalog that names them isn't read. */
function readCapabilityChanges(selection: SessionCapabilitySelectionV1, view: ReturnType<typeof useSessionAuthoringCapabilities>['view']) {
    const names = (kind: 'skill' | 'mcp_server', ids: readonly string[] = []) => ids.map(id => {
        const item = (kind === 'skill' ? view?.skills.items : view?.mcp.items)?.find(candidate => candidate.id === id);
        return item ? item.title ?? item.name : null;
    });
    const say = (found: readonly (string | null)[]) => found.length === 0 ? null
        : found.includes(null) ? String(found.length) : found.join(', ');
    const { mcp, skills } = selection;
    return {
        adds: say([...names('mcp_server', mcp?.forceIncludeServerIds), ...names('skill', skills?.forceIncludeSkillIds)]),
        leavesOut: say([...names('mcp_server', mcp?.forceExcludeServerIds), ...names('skill', skills?.forceExcludeSkillIds),
            ...(skills?.excludeNativeSkillNames ?? [])]),
    };
}

/** "Adds **release-notes**, **changelog**": the names carry the weight, wherever the language puts them. */
function CapabilityChange(props: Readonly<{ words: (names: string) => string; names: string }>) {
    const [before = '', after = ''] = props.words('\u0000').split('\u0000');
    return <Text variant="label" style={styles.changes}>{before}<Text variant="label" emphasis="medium" style={styles.changedNames}>{props.names}</Text>{after}</Text>;
}

/**
 * The same selection as one page row (a Preset): everything there is, or a choice of one's own. "Custom" opens the
 * shared sheet; what it changes stands under the row by name, and "All available here" lets every change go.
 */
export function SessionAuthoringCapabilitiesChoiceItem(props: Readonly<{
    agentId: string;
    context: SessionAuthoringMcpContext;
    portableOnly?: boolean;
    value: SessionCapabilitySelectionV1 | null | undefined;
    onChange: (value: SessionCapabilitySelectionV1 | undefined) => void;
    icon?: React.ReactNode;
    title: string;
    testID: string;
}>) {
    const { chip, view } = useSessionAuthoringCapabilities(props);
    const [open, setOpen] = React.useState(false);
    const anchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const changed = !areSessionCapabilitySelectionsEquivalentV1(props.value, AUTOMATIC_SELECTION);
    // Only a selection with changes has names to read; an untouched row asks nothing until it opens.
    const { onIntent } = chip;
    React.useEffect(() => { if (changed || open) onIntent?.(); }, [changed, onIntent, open]);
    const { adds, leavesOut } = readCapabilityChanges(props.value ?? AUTOMATIC_SELECTION, view);
    return (
        <View ref={anchorRef} collapsable={false}>
            <SegmentedChoiceItem
                testID={props.testID}
                testIDPrefix={props.testID}
                icon={props.icon}
                title={props.title}
                subtitle={t(changed ? 'profilesPage.toolsDescriptionChanged' : 'profilesPage.toolsDescription')}
                contentAlign="start"
                options={[
                    { id: 'all', label: t('profilesPage.toolsAll') },
                    { id: 'custom', label: t('profilesPage.toolsCustom') },
                ]}
                value={changed || open ? 'custom' : 'all'}
                onChange={choice => {
                    if (choice === 'custom') return setOpen(true);
                    setOpen(false);
                    if (changed) props.onChange(undefined);
                }}
                bottomElementInset="text"
                bottomElementOutsidePressable
                bottomElement={changed ? <View testID={`${props.testID}.changes`} style={styles.changesLine}>
                    {adds ? <CapabilityChange words={names => t('profilesPage.toolsAdds', { names })} names={adds} /> : null}
                    {adds && leavesOut ? <Text variant="label" style={styles.changes}>·</Text> : null}
                    {leavesOut ? <CapabilityChange words={names => t('profilesPage.toolsLeavesOut', { names })} names={leavesOut} /> : null}
                    {adds || leavesOut ? <Text variant="label" style={styles.changes}>·</Text> : null}
                    <TextLinkButton testID={`${props.testID}.edit`} presentation="inline" label={t('common.edit')} onPress={() => setOpen(true)} />
                </View> : undefined}
            />
            <CapabilitiesPopover chip={chip} open={open} anchorRef={anchorRef} onRequestClose={() => setOpen(false)} />
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    changesLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 4 },
    changes: { color: theme.colors.text.secondary },
    changedNames: { color: theme.colors.text.primary },
}));
