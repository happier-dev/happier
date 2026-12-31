import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import type { PopoverAnchor } from '@/components/ui/popover';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';

export type MultiSelectCandidate = Readonly<{
    id: string;
    title: string;
    subtitle?: string;
    /** The titled menu group this choice sits in. */
    category?: string;
    /** Shown but not choosable here; its subtitle says why. */
    disabled?: boolean;
}>;

export type MultiSelectFieldProps = Readonly<{
    candidates: ReadonlyArray<MultiSelectCandidate>;
    selectedIds: ReadonlyArray<string>;
    onCommit: (selectedIds: ReadonlyArray<string>) => void | Promise<void>;
    title: string;
    subtitle: (
        selectedCount: number,
        totalCount: number,
        selectedIds: ReadonlySet<string>,
    ) => string;
    emptySubtitle: string;
    searchPlaceholder: string;
    optionTestIDPrefix: string;
    disabled?: boolean;
    minimumSelected?: number;
    exclusiveId?: string;
    testID?: string;
    /** Always offer search (a members list the person scans by name), not only for long lists. */
    searchable?: boolean;
    menuChrome?: boolean;
    /** The menu opens at its trigger's width; by itself only the row trigger's menu does. */
    matchTriggerWidth?: boolean;
    optionsStatus?: Readonly<{ title: string; loading: boolean }>;
    connectAction?: Readonly<{ label: string; onPress: (anchor?: PopoverAnchor) => void }>;
    /** Controlled open state, for a surface that opens the menu from elsewhere (an empty state). */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** A custom trigger can pass its press event to anchor the menu to the pressed control inside it. */
    renderTrigger?: (input: Readonly<{ toggle: (event?: unknown) => void; open: boolean; disabled: boolean }>) => React.ReactNode;
}>;

/** A longer list of choices opens with its search. */
export const SEARCHABLE_CANDIDATE_THRESHOLD = 8;

/** Shared draft-and-commit interaction owner for multi-select fields. */
export const MultiSelectField = React.memo(function MultiSelectField(
    props: MultiSelectFieldProps,
) {
    const { theme } = useUnistyles();
    const [localOpen, setLocalOpen] = React.useState(false);
    const [triggerAnchor, setTriggerAnchor] = React.useState<PopoverAnchor>();
    const open = props.open ?? localOpen;
    const onOpenChange = props.onOpenChange;
    const setOpen = React.useCallback((next: boolean) => {
        setLocalOpen(next);
        onOpenChange?.(next);
    }, [onOpenChange]);
    const [draft, setDraft] = React.useState<ReadonlySet<string> | null>(null);
    const committed = React.useMemo(() => new Set(props.selectedIds), [props.selectedIds]);
    const selected = draft ?? committed;
    const selectedCount = React.useMemo(
        () => props.candidates.reduce(
            (count, candidate) => count + (selected.has(candidate.id) ? 1 : 0),
            0,
        ),
        [props.candidates, selected],
    );

    const { onCommit } = props;
    const commitDraft = React.useCallback((next: ReadonlySet<string>) => {
        if (next.size === committed.size && [...next].every((id) => committed.has(id))) return;
        const remaining = new Set(next);
        const ids: string[] = [];
        for (const candidate of props.candidates) {
            if (remaining.delete(candidate.id)) ids.push(candidate.id);
        }
        void onCommit([...ids, ...remaining]);
    }, [committed, onCommit, props.candidates]);

    const handleOpenChange = React.useCallback((nextOpen: boolean) => {
        setOpen(nextOpen);
        if (nextOpen) {
            setDraft(new Set(props.selectedIds));
            return;
        }
        setTriggerAnchor(undefined);
        if (draft) commitDraft(draft);
        setDraft(null);
    }, [commitDraft, draft, props.selectedIds, setOpen]);

    const items = React.useMemo(() => props.optionsStatus ? [
        { id: 'options-status', disabled: true, ...props.optionsStatus },
    ] : props.candidates.map((candidate) => {
        // A candidate that is not choosable here is never shown as chosen; its stored id still reaches the commit.
        const checked = candidate.disabled !== true && selected.has(candidate.id);
        return {
            id: candidate.id,
            testID: `${props.optionTestIDPrefix}:${candidate.id}`,
            title: candidate.title,
            subtitle: candidate.subtitle,
            ...(candidate.category === undefined ? {} : { category: candidate.category }),
            disabled: candidate.disabled,
            checked,
            multiSelect: true,
        };
    }), [
        props.candidates,
        props.optionTestIDPrefix,
        props.optionsStatus,
        selected,
    ]);

    const matchTriggerWidth = props.matchTriggerWidth ?? !props.renderTrigger;
    const disabled = props.disabled || props.candidates.length === 0;
    // A controlled open request (the empty state's action) seeds the draft the same way a trigger press does.
    React.useEffect(() => {
        if (open && draft === null) setDraft(new Set(props.selectedIds));
    }, [draft, open, props.selectedIds]);
    return (
        <DropdownMenu
            header={props.menuChrome ? <Item title={props.title} subtitle={props.subtitle(selectedCount, props.candidates.length, selected)} mode="info" showChevron={false} showDivider={false} /> : undefined}
            footer={props.menuChrome ? (selection) => <View style={{ padding: theme.space.s12, borderTopWidth: 1, borderTopColor: theme.colors.border.default, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s12 }}>
                {props.connectAction ? <RoundButton testID={`${props.testID}:connect`} size="small" display="inverted" title={props.connectAction.label} onPress={() => { handleOpenChange(false); props.connectAction?.onPress(selection.anchor); }} /> : <View />}
                <RoundButton testID={`${props.testID}:done`} size="small" display="secondary" title={t('common.done')} onPress={() => handleOpenChange(false)} />
            </View> : undefined}
            open={open}
            onOpenChange={handleOpenChange}
            items={items}
            onSelect={(id) => setDraft((current) => {
                const next = new Set(current ?? props.selectedIds);
                if (props.candidates.some((candidate) => candidate.id === id && candidate.disabled)) return next;
                if (props.exclusiveId && id === props.exclusiveId) return new Set([id]);
                if (props.exclusiveId) next.delete(props.exclusiveId);
                if (next.has(id)) {
                    if (next.size <= (props.minimumSelected ?? 0)) return next;
                    next.delete(id);
                } else {
                    next.add(id);
                }
                return next;
            })}
            closeOnSelect={false}
            selectedId={null}
            variant="selectable"
            rowKind="item"
            showCategoryTitles={props.candidates.some((candidate) => candidate.category !== undefined)}
            // A section button (Manage members) is narrower than its list; a field row is not.
            matchTriggerWidth={matchTriggerWidth}
            popoverAnchor={triggerAnchor}
            {...(props.renderTrigger ? { placement: 'bottom' as const, popoverAnchorAlign: 'end' as const, ...(matchTriggerWidth ? {} : { maxWidthCap: 360 }) } : {})}
            search={props.searchable === true || props.candidates.length > SEARCHABLE_CANDIDATE_THRESHOLD}
            searchPlaceholder={props.searchPlaceholder}
            trigger={({ toggle, open: isOpen }) => props.renderTrigger ? props.renderTrigger({
                toggle: (event) => {
                    if (!isOpen) setTriggerAnchor(resolvePressTriggerAnchor(event));
                    toggle();
                },
                open: isOpen,
                disabled,
            }) : (
                <Item
                    testID={props.testID}
                    title={props.title}
                    subtitle={props.candidates.length === 0
                        ? props.emptySubtitle
                        : props.subtitle(selectedCount, props.candidates.length, selected)}
                    rightElement={(
                        <Icon
                            name={isOpen ? 'caret-up' : 'caret-down'}
                            size={20}
                            color={theme.colors.text.secondary}
                        />
                    )}
                    onPress={disabled ? undefined : toggle}
                    disabled={disabled}
                    showChevron={false}
                />
            )}
        />
    );
});
