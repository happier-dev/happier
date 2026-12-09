import * as React from 'react';
import { View, type LayoutChangeEvent, type StyleProp, type ViewStyle, type ScrollView as NativeScrollView } from 'react-native';
import { ScrollView } from 'react-native-gesture-handler';
import type { HappierSelectionActionBarHost } from '@happier-dev/plugin-ui/presentation';
import { useHorizontalScrollEdgeMask } from '@/components/ui/scroll/useHorizontalScrollEdgeMask';
import { usePublishCockpitBarScrolls } from '@/components/navigation/mobile/chrome/bars/cockpitBarScrollState';

/** Core and hosted plugin verbs share the phone tab bars' axis, gesture and edge-mask owners. */
export function SelectionBarVerbStrip(props: React.ComponentProps<NonNullable<HappierSelectionActionBarHost['VerbStrip']>>) {
    usePublishCockpitBarScrolls(props.scrolling);
    const { scrolling, scrollerRef, children, style, onLayout, onScroll, contentContainerStyle, keyboardShouldPersistTaps, ...scrollProps } = props;
    const items = React.Children.toArray(children);
    const layouts = React.useRef(new Map<React.Key, Readonly<{ x: number; width: number }>>());
    const keys = new Set<React.Key>(items.map((item, index) => React.isValidElement(item) ? item.key ?? index : index));
    for (const key of layouts.current.keys()) if (!keys.has(key)) layouts.current.delete(key);
    const getItems = React.useCallback(() => [...layouts.current.values()].sort((a, b) => a.x - b.x), []);
    const mask = useHorizontalScrollEdgeMask({ getItems });
    const scroller = (
            <ScrollView {...scrollProps}
                keyboardShouldPersistTaps={typeof keyboardShouldPersistTaps === 'boolean'
                    ? (keyboardShouldPersistTaps ? 'always' : 'never')
                    : keyboardShouldPersistTaps}
                style={mask.scrollerStyle} contentContainerStyle={contentContainerStyle as StyleProp<ViewStyle>} horizontal showsHorizontalScrollIndicator={false}
                ref={node => { if (scrollerRef) scrollerRef.current = node as NativeScrollView | null; }}
                onContentSizeChange={mask.onContentSizeChange}
                onScroll={event => { mask.onScroll(event); onScroll?.(event); }}>
                {items.map((item, index) => React.isValidElement<{ onLayout?: (event: LayoutChangeEvent) => void }>(item)
                    ? React.cloneElement(item, { onLayout: event => {
                        layouts.current.set(item.key ?? index, event.nativeEvent.layout);
                        item.props.onLayout?.(event);
                        mask.onItemsLayout();
                    } }) : item)}
            </ScrollView>
    );
    return <View style={style as StyleProp<ViewStyle>} onLayout={event => { mask.onViewportLayout(event); onLayout?.(event); }}>
        {mask.wrapScroller(scroller)}
    </View>;
}
