import type { GlyphInkMap } from '@happier-dev/brand/glyph-scene';
import type { SkImage } from '@shopify/react-native-skia';
import type { FocusReturnTarget } from '@/keyboard/focusReturn';
import type { View } from 'react-native';
import type { WindowFlightRect } from '../rectFlipGeometry';

export type StepAnchor = Readonly<{ testID?: string; rect: WindowFlightRect }>;
/** A press as the native host reports it: a touch, or an activation without one. */
export type NativePressEvent = Readonly<{
    target: unknown;
    currentTarget: unknown;
    nativeEvent: Readonly<{ pageX: number; pageY: number }>;
}>;
export type StepMoveKind = 'step' | 'back' | 'notice' | 'home';
export type StepMove<T = void> = Readonly<{
    layer: string;
    kind: StepMoveKind;
    commit: () => T;
    fromWelcome?: boolean;
    toWelcome?: boolean;
    /** Keep the outgoing signed-out shell painted across a cold route replacement. */
    onSettled?: (outcome: StepBuildResult) => void;
}>;

export type StepBuild = Readonly<{
    layer: string;
    choreography: 'opening' | 'home';
    epoch?: number;
    leadSeconds?: number;
    interactive?: boolean;
}>;

export type StepBuildResult = 'settled' | 'skipped';

export type StepGrid = Readonly<{ width: number; height: number; cols: number; rows: number; cell: readonly [number, number] }>;
export type StepWebLeaf = Readonly<{ element: HTMLElement; rect: WindowFlightRect }>;
export type StepFreeze = Readonly<{
    rect: WindowFlightRect;
    clone?: HTMLElement;
    webBackdrop?: HTMLElement;
    webAtmosphere?: HTMLElement;
    image?: SkImage;
    ink?: GlyphInkMap;
    control?: HTMLElement | null;
    webLeaves?: readonly StepWebLeaf[];
    webFocal?: HTMLElement;
    webChrome?: readonly HTMLElement[];
    release: () => void;
}>;

export type StepMotionLayerHandle = Readonly<{
    key: string;
    backTestID?: string;
    compact: boolean;
    warmOnMount: boolean;
    webElement: () => HTMLElement | null;
    /** The shell chrome that leaves with a step; `shell` adds what stays across steps, which the opening also builds. */
    webChrome?: (scope?: 'shell') => readonly HTMLElement[];
    webAtmosphere?: () => HTMLElement | undefined;
    nativeElement: () => View | null;
    focal: (returnTo?: string) => FocusReturnTarget;
    paintOpacity: (values: readonly number[], durationMs: number, delayMs: number) => () => void;
    focus: (returnTo?: string, allowLateFocal?: boolean) => boolean;
    fadeIn: (onSettled: () => void, rise: boolean, duration?: number) => () => void;
}>;
