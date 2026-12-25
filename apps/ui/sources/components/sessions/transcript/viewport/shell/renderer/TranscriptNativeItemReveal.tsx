import * as React from 'react';
import type { View } from 'react-native';
import { NativeFindMarkContext, type NativeFindMark } from '@/components/ui/text/nativeFindMark';

type NativeItemReveal = (node: View) => (() => void) | undefined;

const TranscriptNativeItemRevealContext = React.createContext<NativeItemReveal | null>(null);

/** A mounted child asks its transcript renderer to measure and reveal it through the jump owner. */
export function useTranscriptNativeItemReveal(): NativeItemReveal | null {
    return React.useContext(TranscriptNativeItemRevealContext);
}

export function TranscriptNativeItemRevealProvider(props: Readonly<{
    index: number;
    reveal: (index: number, node: View) => (() => void) | undefined;
    onFindMark: (index: number, mark: NativeFindMark) => () => void;
    children: React.ReactNode;
}>) {
    const { index, onFindMark, reveal } = props;
    const value = React.useCallback((node: View) => reveal(index, node), [index, reveal]);
    const onMark = React.useCallback((mark: NativeFindMark) => onFindMark(index, mark), [index, onFindMark]);
    return <TranscriptNativeItemRevealContext.Provider value={value}>
        <NativeFindMarkContext.Provider value={onMark}>{props.children}</NativeFindMarkContext.Provider>
    </TranscriptNativeItemRevealContext.Provider>;
}
