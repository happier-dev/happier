import * as React from 'react';
import { View, type StyleProp, type ViewStyle, type ScrollView as NativeScrollView } from 'react-native';
import { ScrollView } from 'react-native-gesture-handler';
import type { HappierSelectionActionBarHost } from '@happier-dev/plugin-ui/presentation';
import { HorizontalScrollEdgeMask } from '@/components/ui/scroll/HorizontalScrollEdgeMask';
import { resolveHorizontalScrollEdgeMaskRamps } from '@/components/ui/scroll/resolveScrollEdgeMaskStyle';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { usePublishCockpitBarScrolls } from '@/components/navigation/mobile/chrome/bars/cockpitBarScrollState';

/** Core and hosted plugin verbs share the phone tab bars' axis, gesture and edge-mask owners. */
export function SelectionBarVerbStrip(props: React.ComponentProps<NonNullable<HappierSelectionActionBarHost['VerbStrip']>>) {
    usePublishCockpitBarScrolls(props.scrolling);
    const fades = useScrollEdgeFades({ enabledEdges: { left: true, right: true }, overflowThreshold: 4, edgeThreshold: 2 });
    const [width, setWidth] = React.useState(0);
    const { scrolling, scrollerRef, children, style, ...scrollProps } = props;
    const ramps = resolveHorizontalScrollEdgeMaskRamps({ top: false, bottom: false, left: fades.visibility.left, right: fades.visibility.right });
    return <View style={style as StyleProp<ViewStyle>} onLayout={event => { setWidth(event.nativeEvent.layout.width); fades.onViewportLayout(event); props.onLayout?.(event); }}>
        <HorizontalScrollEdgeMask ramps={ramps} width={width} style={{ flexShrink: 1 }}>
            <ScrollView {...scrollProps} contentContainerStyle={props.contentContainerStyle as StyleProp<ViewStyle>} horizontal showsHorizontalScrollIndicator={false}
                ref={node => { if (scrollerRef) scrollerRef.current = node as NativeScrollView | null; }}
                onContentSizeChange={fades.onContentSizeChange}
                onScroll={event => { fades.onScroll(event); props.onScroll?.(event); }}>
                {children}
            </ScrollView>
        </HorizontalScrollEdgeMask>
    </View>;
}
