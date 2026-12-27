import * as React from 'react';
import { act } from 'react';
import { StyleSheet, type View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { StepMotionStage, useStepMotionStage } from '@/components/ui/motion/stepMotion/StepMotionStage';

import { WorkflowPanel } from './WorkflowPanel';

vi.mock('react-native', async () => {
  const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeNativeMock({ platformOS: 'android' });
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});
// The native graphics boundary: this test reads the page, not the glyphs.
vi.mock('@/components/atmosphere/glyph/GlyphSurface', () => ({ GlyphSurface: () => null }));

it("keeps a phone's Welcome out of sight while the opening draws its mark, and shows it once the opening ends", async () => {
  setReducedMotionPreferenceOverride(false);
  let stage: ReturnType<typeof useStepMotionStage> = null;
  function Welcome() {
    stage = useStepMotionStage();
    return <WorkflowPanel variant="mobile" isWelcomeStep transitionKey="welcome">{null}</WorkflowPanel>;
  }
  const screen = await renderScreen(<StepMotionStage><Welcome /></StepMotionStage>);
  const wordsOpacity = () => {
    const pane = screen.findAllHostsByTestId('unauth-shell-workflow-pane')[0];
    const { opacity } = StyleSheet.flatten(pane?.props.style) as { opacity?: unknown };
    return Number(typeof opacity === 'object' && opacity && '__getValue' in opacity
      ? (opacity as { __getValue(): number }).__getValue() : opacity);
  };
  // Fabric's measurable native view is the layout boundary in this test.
  const view = { getBoundingClientRect: () => ({ x: 16, y: 220, width: 380, height: 340 }) } as unknown as View;
  try {
    await act(async () => {
      stage!.attach({
        key: 'opening-destination', compact: true, warmOnMount: true, webElement: () => null, nativeElement: () => view,
        focal: () => null, focus: () => false, paintOpacity: () => () => {}, fadeIn: () => () => {},
      });
      stage!.prepareBuild();
      await vi.dynamicImportSettled();
    });
    expect(stage!.isBuildReady()).toBe(true);
    expect(wordsOpacity()).toBe(1);
    await act(async () => {
      void stage!.build({ layer: 'opening-destination', choreography: 'opening', epoch: performance.now(), leadSeconds: 60 });
    });
    expect(wordsOpacity()).toBe(0);
    await act(async () => { stage!.settle(); });
    expect(wordsOpacity()).toBe(1);
  } finally {
    setReducedMotionPreferenceOverride(null);
    standardCleanup();
  }
});
