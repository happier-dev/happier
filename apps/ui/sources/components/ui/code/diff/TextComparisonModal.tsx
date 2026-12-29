import * as React from 'react';
import { View } from 'react-native';

import { resolveProseDiffPresentation } from './diffPresentationStyle';
import { DiffViewer } from '@/components/ui/code/diff/DiffViewer';
import { Modal } from '@/modal';

type ComparisonProps = Readonly<{ oldText: string; newText: string; filePath: string; subtitle: string; labels?: { oldLabel: string; newLabel: string }; contextLines?: number }>;

function TextComparisonModal(props: ComparisonProps) {
    const [width, setWidth] = React.useState<number | null>(null);
    return (
        <View onLayout={props.labels ? event => setWidth(event.nativeEvent.layout.width) : undefined} style={{ flex: 1, minHeight: 240 }}>
            <DiffViewer mode="text" oldText={props.oldText} newText={props.newText} filePath={props.filePath} contextLines={props.contextLines} virtualized wrapLines showLineNumbers showPrefix
                {...(props.labels ? { face: 'prose', prose: props.labels, presentationStyleOverride: resolveProseDiffPresentation(width) } : {})} />
        </View>
    );
}

/** Read-only comparison of two text snapshots; the caller owns their meaning. */
export function showTextComparison(props: ComparisonProps, onClose?: () => void) {
    return Modal.show({
        onRequestClose: onClose,
        onHostUnmount: onClose,
        component: TextComparisonModal,
        props,
        chrome: {
            kind: 'card',
            title: props.filePath,
            subtitle: props.subtitle,
            scrollHost: 'body',
            bodyScroll: 'none',
            dimensions: { width: 900, maxHeightRatio: 0.85, size: 'lg' },
        },
    });
}
