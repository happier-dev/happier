import * as React from 'react';

type UsagePopoverSlot = Readonly<{
    pinnedId: string | null;
    hoveredId: string | null;
}>;

type UsagePopoverSlotState = Readonly<{
    slot: UsagePopoverSlot;
    setSlot: React.Dispatch<React.SetStateAction<UsagePopoverSlot>>;
}>;

const EMPTY_SLOT: UsagePopoverSlot = { pinnedId: null, hoveredId: null };

const UsagePopoverSlotContext = React.createContext<UsagePopoverSlotState | null>(null);

function useUsagePopoverSlotState(): UsagePopoverSlotState {
    const [slot, setSlot] = React.useState<UsagePopoverSlot>(EMPTY_SLOT);
    return React.useMemo(() => ({ slot, setSlot }), [slot]);
}

/**
 * Owns the single open popover of the usage controls it wraps. The gauges and their overflow sit
 * in one row that stays pressable while a popover is open, so opening one has to replace the other.
 */
export function AgentInputUsagePopoverGroup(props: Readonly<{ children: React.ReactNode }>): React.ReactElement {
    const state = useUsagePopoverSlotState();
    return (
        <UsagePopoverSlotContext.Provider value={state}>
            {props.children}
        </UsagePopoverSlotContext.Provider>
    );
}

/** One usage control's popover state. Outside a group the control only coordinates with itself. */
export function useAgentInputUsagePopover(): Readonly<{
    open: boolean;
    togglePinned: () => void;
    setHovered: (hovered: boolean) => void;
    close: () => void;
}> {
    const id = React.useId();
    const ownState = useUsagePopoverSlotState();
    const { slot, setSlot } = React.useContext(UsagePopoverSlotContext) ?? ownState;

    const togglePinned = React.useCallback(() => {
        setSlot((current) => ({
            pinnedId: current.pinnedId === id ? null : id,
            hoveredId: current.hoveredId === id ? id : null,
        }));
    }, [id, setSlot]);

    const setHovered = React.useCallback((hovered: boolean) => {
        setSlot((current) => {
            if (hovered) return { ...current, hoveredId: id };
            return current.hoveredId === id ? { ...current, hoveredId: null } : current;
        });
    }, [id, setSlot]);

    // Only gives up this control's own claim: a late close request must not dismiss its replacement.
    const close = React.useCallback(() => {
        setSlot((current) => (current.pinnedId === id || current.hoveredId === id
            ? {
                pinnedId: current.pinnedId === id ? null : current.pinnedId,
                hoveredId: current.hoveredId === id ? null : current.hoveredId,
            }
            : current));
    }, [id, setSlot]);

    // A gauge can leave the row while hovered or open, and then never reports its own close.
    React.useEffect(() => close, [close]);

    return { open: (slot.hoveredId ?? slot.pinnedId) === id, togglePinned, setHovered, close };
}
