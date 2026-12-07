import * as React from 'react';
import { act } from 'react';
import { Platform } from 'react-native';
import * as rnw from 'react-native-web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, renderScreen } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useGlyphClock } from '@/components/atmosphere/moments/useMomentClock';
import * as featureStrategy from '@/sync/domains/features/featureDecisionProbeStrategy';
import { useFeatureDecisions } from '@/hooks/server/useFeatureDecision';
import * as voiceReadiness from '@/voice/settings/projectVoiceConversationReadiness';
import { VoiceSetupBlockProjection } from '@/voice/settings/setup/VoiceSetupItem';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';

const originalPlatform = Platform.OS;

afterEach(() => {
    Platform.OS = originalPlatform;
    vi.restoreAllMocks();
});

describe('W22-B web pointerEvents, VoiceSetup, GlyphClock & feature-decision typing-window cost contracts', () => {
    it('compiles web box-none and none pointerEvents via RNW StyleSheet.create so browsers receive real CSS classes instead of invalid inline pointer-events: box-none', async () => {
        vi.resetModules();
        vi.doMock('react-native', () => rnw);
        try {
            const mod = await import('./resolveOverlayPointerEvents');
            const boxNone = mod.resolveOverlayPointerEvents('box-none');
            const none = mod.resolveOverlayPointerEvents('none');
            expect(boxNone.nativePointerEvents).toBeUndefined();
            expect(boxNone.webStyle).toBeDefined();
            expect(none.webStyle).toBeDefined();

            // Real react-native-web StyleSheet() compiles registered StyleSheet.create rules to atomic classNames
            // (e.g. "r-12vffkv") and leaves inline style null. An unregistered inline `{ pointerEvents: 'box-none' }`
            // returns `['', { pointerEvents: 'box-none' }]` which browsers silently discard!
            const compiledBoxNone = (rnw.StyleSheet as unknown as (style: unknown) => [string, Record<string, unknown> | null])([boxNone.webStyle]);
            const compiledNone = (rnw.StyleSheet as unknown as (style: unknown) => [string, Record<string, unknown> | null])([none.webStyle]);
            expect(compiledBoxNone[0]).not.toBe('');
            expect(compiledBoxNone[1]).toBeNull();
            expect(compiledNone[0]).not.toBe('');
            expect(compiledNone[1]).toBeNull();
        } finally {
            vi.doUnmock('react-native');
            vi.resetModules();
        }
    });

    it('runs 0 VoiceSetup agent-selection projections when the hosting surface is hidden behind another route', async () => {
        const agentSelectionSpy = vi.spyOn(voiceReadiness, 'projectVoiceConversationAgentSelection');
        const publish = vi.fn();
        const screen = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active={false} presentationActive={false}>
                <VoiceSetupBlockProjection layout="card" publish={publish} />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        try {
            expect(agentSelectionSpy).toHaveBeenCalledTimes(0);
        } finally {
            await screen.unmount();
            agentSelectionSpy.mockRestore();
        }
    });

    it('does 0 redundant paint calls when digitCadence toggles on a still GlyphSurface', async () => {
        const paint = vi.fn();
        function Clock({ digitCadence }: { digitCadence: boolean }) {
            useGlyphClock(null, 'still', paint, false, undefined, digitCadence);
            return null;
        }
        const screen = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active={true}>
                <Clock digitCadence={true} />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        try {
            expect(paint).toHaveBeenCalledTimes(1);
            await act(async () => {
                await screen.update(
                    <PluginSurfaceFocusEligibilityProvider active={true}>
                        <Clock digitCadence={false} />
                    </PluginSurfaceFocusEligibilityProvider>,
                );
            });
            await act(async () => {
                await screen.update(
                    <PluginSurfaceFocusEligibilityProvider active={true}>
                        <Clock digitCadence={true} />
                    </PluginSurfaceFocusEligibilityProvider>,
                );
            });
            // Toggling digitCadence on a still renderer must NOT repaint the full canvas.
            expect(paint).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
        }
    });

    it('does 0 extra feature-strategy resolutions across repeated typing-window rerenders in useFeatureDecisions', async () => {
        const featureIds: readonly FeatureId[] = ['voice', 'automations', 'memory.search'];
        const strategySpy = vi.spyOn(featureStrategy, 'resolveFeatureDecisionSnapshotStrategy');
        let rerenderTick = 0;
        const hook = await renderHook(() => {
            void rerenderTick;
            return useFeatureDecisions(featureIds);
        });
        try {
            const afterMount = strategySpy.mock.calls.length;
            expect(afterMount).toBeGreaterThan(0);
            for (let i = 0; i < 6; i += 1) {
                rerenderTick += 1;
                await hook.rerender();
            }
            // 6 keystroke rerenders with unchanged inputs -> 0 extra strategy resolutions.
            expect(strategySpy.mock.calls.length).toBe(afterMount);
        } finally {
            await hook.unmount();
            strategySpy.mockRestore();
        }
    });
});
