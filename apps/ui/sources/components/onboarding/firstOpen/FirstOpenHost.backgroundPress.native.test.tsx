import * as React from 'react';
import { act } from 'react';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import type { GlyphSurfaceProps } from '@/components/atmosphere/glyph/glyphSurfaceTypes';
import { StepMotionStage, usePrepareStepBuild, useStepMotionStage } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';

import { FirstOpenHost } from './FirstOpenHost';
import * as scene from './FirstOpenScene';
import { useFirstOpenContentLayout, useFirstOpenWelcomePlanet } from './FirstOpenWelcomeModelContext';
import { createFirstOpenLayoutRecorder } from './useFirstOpenBoot';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
// The native graphics boundary: ready at once, and the test ends its motion.
const glyphs = vi.hoisted(() => ({ motion: undefined as GlyphSurfaceProps['motion'] }));
vi.mock('@/components/atmosphere/glyph/GlyphSurface', () => ({
    GlyphSurface: ({ testID, motion, onReady }: GlyphSurfaceProps) => {
        if (testID === 'first-open.scene') glyphs.motion = motion;
        React.useEffect(() => { onReady?.('ready'); }, [onReady]);
        return React.createElement('GlyphSurface', { testID });
    },
}));

it('ends the scene held for the Welcome planet on a background touch', async () => {
    setReducedMotionPreferenceOverride(false);
    const focus = vi.fn();
    const opening = { decision: 'in-app' as const, scene, release: () => {}, recordLayout: createFirstOpenLayoutRecorder() };
    // Fabric's measurable native view is the layout boundary in this test.
    const view = { getBoundingClientRect: () => ({ x: 0, y: 0, width: 390, height: 844 }) } as unknown as View;
    function Welcome() {
        const onLayout = useFirstOpenContentLayout();
        useFirstOpenWelcomePlanet();
        return <View testID="welcome" onLayout={onLayout ?? undefined} />;
    }
    function App() {
        const stage = useStepMotionStage();
        usePrepareStepBuild(true);
        React.useLayoutEffect(() => stage?.attach({
            key: 'workflow', compact: true, warmOnMount: true, webElement: () => null, nativeElement: () => view,
            focal: () => null, focus, paintOpacity: () => () => {}, fadeIn: () => () => {},
        }), [stage]);
        return <FirstOpenHost opening={opening}><Welcome /></FirstOpenHost>;
    }
    try {
        const screen = await renderScreen(<StepMotionStage><App /></StepMotionStage>);
        await act(async () => { await vi.dynamicImportSettled(); });
        await act(async () => screen.findByTestId('welcome')?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } } }));
        const background = () => screen.findAll(node => typeof node.props.onStartShouldSetResponder === 'function')[0];
        const press = () => act(async () => { background()?.props.onStartShouldSetResponder(); });
        await press();
        // The build itself answers a touch while it runs.
        expect(screen.findByTestId('first-open.scene')).toBeTruthy();

        const { motion } = glyphs;
        if (motion?.kind !== 'transition' || !motion.onSettled) throw new Error('The build must draw in the opening scene');
        await act(async () => motion.onSettled?.());
        expect(screen.findByTestId('first-open.scene')).toBeTruthy();
        await press();
        expect(screen.findByTestId('first-open.scene')).toBeNull();
        expect(focus).toHaveBeenCalledOnce();
    } finally {
        setReducedMotionPreferenceOverride(null);
        standardCleanup();
    }
});
