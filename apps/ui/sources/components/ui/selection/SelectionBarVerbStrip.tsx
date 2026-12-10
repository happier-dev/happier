import * as React from 'react';
import { View, type LayoutChangeEvent, type StyleProp, type ViewStyle, type ScrollView as NativeScrollView } from 'react-native';
import { ScrollView } from 'react-native-gesture-handler';
import type { HappierSelectionActionBarHost } from '@happier-dev/plugin-ui/presentation';
import { useHorizontalScrollEdgeMask } from '@/components/ui/scroll/useHorizontalScrollEdgeMask';
import { usePublishCockpitBarScrolls } from '@/components/navigation/mobile/chrome/bars/cockpitBarScrollState';
import { useEventCallback } from '@/hooks/ui/useEventCallback';

/** Core and hosted plugin verbs share the phone tab bars' axis, gesture and edge-mask owners. */
export function SelectionBarVerbStrip(props: React.ComponentProps<NonNullable<HappierSelectionActionBarHost['VerbStrip']>>) {
    usePublishCockpitBarScrolls(props.scrolling);
    const { scrolling, scrollerRef, children, style, onLayout, onScroll, contentContainerStyle, keyboardShouldPersistTaps, ...scrollProps } = props;
    const items = React.Children.toArray(children);
    const [layouts] = React.useState(() => new Map<React.Key, Readonly<{ x: number; width: number }>>());
    const [itemOnLayoutByKey] = React.useState(() => new Map<React.Key, ((event: LayoutChangeEvent) => void) | undefined>());
    const [itemLayoutCallbacks] = React.useState(() => new Map<React.Key, (event: LayoutChangeEvent) => void>());
    const keys = new Set<React.Key>();
    for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        const key = React.isValidElement(item) ? item.key ?? index : index;
        keys.add(key);
    }
    for (const key of layouts.keys()) if (!keys.has(key)) layouts.delete(key);
    for (const key of itemOnLayoutByKey.keys()) if (!keys.has(key)) itemOnLayoutByKey.delete(key);
    for (const key of itemLayoutCallbacks.keys()) if (!keys.has(key)) itemLayoutCallbacks.delete(key);
    const getItems = React.useCallback(() => [...layouts.values()].sort((a, b) => a.x - b.x), [layouts]);
    const mask = useHorizontalScrollEdgeMask({ getItems });
    const notifyItemsLayout = useEventCallback(() => mask.onItemsLayout());
    const setScrollerRef = useEventCallback((node: unknown) => {
        if (scrollerRef) scrollerRef.current = node as NativeScrollView | null;
    });
    const handleScroll = useEventCallback((event: Parameters<NonNullable<typeof onScroll>>[0]) => {
        mask.onScroll(event);
        onScroll?.(event);
    });
    const handleViewportLayout = useEventCallback((event: LayoutChangeEvent) => {
        mask.onViewportLayout(event);
        onLayout?.(event);
    });
    const getItemLayoutHandler = (key: React.Key, itemOnLayout?: (event: LayoutChangeEvent) => void) => {
        itemOnLayoutByKey.set(key, itemOnLayout);
        let handler = itemLayoutCallbacks.get(key);
        if (!handler) {
            handler = (event: LayoutChangeEvent) => {
                layouts.set(key, event.nativeEvent.layout);
                itemOnLayoutByKey.get(key)?.(event);
                notifyItemsLayout();
            };
            itemLayoutCallbacks.set(key, handler);
        }
        return handler;
    };
    const scroller = (
            <ScrollView {...scrollProps}
                keyboardShouldPersistTaps={typeof keyboardShouldPersistTaps === 'boolean'
                    ? (keyboardShouldPersistTaps ? 'always' : 'never')
                    : keyboardShouldPersistTaps}
                style={mask.scrollerStyle} contentContainerStyle={contentContainerStyle as StyleProp<ViewStyle>} horizontal showsHorizontalScrollIndicator={false}
                ref={setScrollerRef}
                onContentSizeChange={mask.onContentSizeChange}
                onScroll={handleScroll}>
                {items.map((item, index) => React.isValidElement<{ onLayout?: (event: LayoutChangeEvent) => void }>(item)
                    ? React.cloneElement(item, { onLayout: getItemLayoutHandler(item.key ?? index, item.props.onLayout) }) : item)}
            </ScrollView>
    );
    return <View style={style as StyleProp<ViewStyle>} onLayout={handleViewportLayout}>
        {mask.wrapScroller(scroller)}
    </View>;
}
