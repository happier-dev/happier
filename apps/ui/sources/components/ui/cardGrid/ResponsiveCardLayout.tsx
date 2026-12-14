import * as React from 'react';
import { Platform } from 'react-native';

import { requireReactDOM } from '@/utils/web/reactDomCjs';

export type PlaceCard = (id: string, child: React.ReactNode) => React.ReactNode;
type CardLayoutProps = Readonly<{ arrange: (place: PlaceCard) => React.ReactNode }>;

/** The packer places shells. On web their widgets keep one keyed React parent across sizes. */
export function ResponsiveCardLayout(props: CardLayoutProps) {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return props.arrange((_id, child) => child);
    return <WebCardLayout {...props} />;
}

function WebCardLayout(props: CardLayoutProps) {
    const placement = React.useMemo(createWidgetPlacement, []);
    const widgets: React.ReactNode[] = [];
    const arranged = props.arrange((id, child) => {
        widgets.push(<WidgetLayoutBody key={id} id={id} placement={placement}>{child}</WidgetLayoutBody>);
        return <WidgetLayoutSlot id={id} placement={placement} />;
    });
    return <>{arranged}{widgets}</>;
}

const contentsStyle = { display: 'contents' } as const;

function WidgetLayoutSlot({ id, placement }: Readonly<{ id: string; placement: WidgetPlacement }>) {
    const attach = React.useCallback((node: HTMLDivElement | null) => placement.place(id, node), [id, placement]);
    return <div ref={attach} style={contentsStyle} />;
}

function WidgetLayoutBody({ id, placement, children }: React.PropsWithChildren<Readonly<{ id: string; placement: WidgetPlacement }>>) {
    const host = React.useMemo(() => {
        const node = document.createElement('div');
        node.style.display = 'contents';
        return node;
    }, []);
    React.useLayoutEffect(() => placement.mount(id, host), [id, host, placement]);
    const reactDOM = requireReactDOM() as Pick<typeof import('react-dom'), 'createPortal'>;
    return reactDOM.createPortal(children, host);
}

type WidgetPlacement = ReturnType<typeof createWidgetPlacement>;
type WidgetSlot = {
    node: HTMLDivElement | null;
    host: HTMLDivElement | null;
    focus: HTMLElement | null;
};

function createWidgetPlacement() {
    const slots = new Map<string, WidgetSlot>();
    const get = (id: string) => {
        const existing = slots.get(id);
        if (existing) return existing;
        const slot: WidgetSlot = { node: null, host: null, focus: null };
        slots.set(id, slot);
        return slot;
    };
    const prune = (id: string, slot: WidgetSlot) => {
        if (!slot.node && !slot.host) slots.delete(id);
    };
    return {
        place(id: string, node: HTMLDivElement | null) {
            const slot = get(id);
            if (!node && slot.host) {
                const active = slot.host.ownerDocument.activeElement;
                if (active instanceof HTMLElement && slot.host.contains(active)) slot.focus = active;
            }
            slot.node = node;
            moveWidgetLayoutBody(slot);
            prune(id, slot);
        },
        mount(id: string, host: HTMLDivElement) {
            const slot = get(id);
            slot.host = host;
            moveWidgetLayoutBody(slot);
            return () => {
                host.remove();
                slot.host = null;
                slot.focus = null;
                prune(id, slot);
            };
        },
    };
}

function moveWidgetLayoutBody(slot: WidgetSlot) {
    const { node, host, focus } = slot;
    if (!node || !host || host.parentNode === node) return;
    node.appendChild(host);
    slot.focus = null;
    // Keep an active control focused if the old parent was removed during this layout commit.
    const document = host.ownerDocument;
    if (focus && document.activeElement === document.body && host.contains(focus)) focus.focus({ preventScroll: true });
}
