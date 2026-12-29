import * as React from 'react';
import { drawPlanetMarkFrame } from '@happier-dev/brand/planet';
import { resolveVoiceMarkGeometry } from '@/components/voice/presence/voiceMarkGeometry';
import renderer, { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';

import {
    readReanimatedFrameCallbacks,
    resetReanimatedFrameCallbacks,
    type ReanimatedFrameCallbackRecord,
} from '@/dev/testkit/mocks/reanimated';
import {
    voiceRuntimeLevelStore,
    type VoiceRuntimeLevelWriter,
} from '@/voice/runtime/levels/voiceRuntimeLevelStore';

import {
    VoiceEnergyProvider,
    useVoiceEnergy,
    useVoiceEnergyPresence,
    type VoiceEnergy,
    type VoiceEnergyState,
} from './useVoiceEnergy';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const nativeScheduler = vi.hoisted(() => ({ pendingJs: null as Array<() => void> | null }));
const appState = await vi.hoisted(async () => {
    const { createReactNativeAppStateEmitter } = await import('@/dev/testkit/runtime/reactNativeRuntime');
    return createReactNativeAppStateEmitter();
});
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    const native = await createReactNativeNativeMock({ platformOS: 'ios' });
    // Keep the emitter's live currentState getter; the native factory's generic
    // object merge otherwise samples it once and freezes background state.
    return { ...native, AppState: appState.appState };
});
// Native Reanimated reacts to SharedValue changes even when React and the frame clock are paused.
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return {
        ...createReanimatedModuleMock({ reactiveDerivedValues: true }),
        runOnJS: <T extends unknown[],>(callback: (...args: T) => void) => (...args: T) => {
            if (nativeScheduler.pendingJs) nativeScheduler.pendingJs.push(() => callback(...args));
            else callback(...args);
        },
    };
});

const LISTENING: VoiceEnergyState = { luminosity: 0.62, energized: true, direction: 'inward' };
const ENDED: VoiceEnergyState = { luminosity: 0.18, energized: false, direction: 'none' };

const FRAME_MS = 1000 / 60;

let energy: VoiceEnergy | null = null;

function EnergyProbe(): null {
    energy = useVoiceEnergy();
    const presence = useVoiceEnergyPresence();
    React.useEffect(() => {
        presence.acquire();
        return () => presence.release();
    }, [presence]);
    return null;
}

function frameRecord(): ReanimatedFrameCallbackRecord {
    const records = readReanimatedFrameCallbacks();
    expect(records).toHaveLength(1);
    return records[0]!;
}

/** Feeds the store until its own ATTACK/RELEASE envelope has settled on `sample`. */
function drive(writer: VoiceRuntimeLevelWriter, sample: number, times = 24): void {
    // Opening or closing a source moves React state in the provider.
    act(() => {
        for (let i = 0; i < times; i += 1) writer.write(sample);
    });
}

describe('VoiceEnergyProvider audio bridge', () => {
    let tree: renderer.ReactTestRenderer | null = null;
    let elapsedMs = 0;
    const writers: VoiceRuntimeLevelWriter[] = [];

    beforeEach(() => {
        resetReanimatedFrameCallbacks();
        energy = null;
        elapsedMs = 0;
        setReducedMotionPreferenceOverride(false);
        appState.emit('active');
    });

    afterEach(() => {
        nativeScheduler.pendingJs = null;
        act(() => {
            for (const writer of writers.splice(0)) writer.close();
            tree?.unmount();
        });
        tree = null;
        setReducedMotionPreferenceOverride(null);
    });

    function openWriter(channel: 'input' | 'output'): VoiceRuntimeLevelWriter {
        const writer = voiceRuntimeLevelStore.open({ channel, sourceId: `test-${channel}` });
        writers.push(writer);
        return writer;
    }

    function scene(attemptActive: boolean): React.ReactElement {
        return (
            <VoiceEnergyProvider
                state={attemptActive ? LISTENING : ENDED}
                activation={{ providerReady: true, attemptActive, micCaptureActive: attemptActive }}
            >
                <EnergyProbe />
            </VoiceEnergyProvider>
        );
    }

    function mount(): void {
        act(() => {
            tree = renderer.create(scene(true));
        });
    }

    function endAttempt(): void {
        act(() => {
            tree!.update(scene(false));
        });
    }

    function runFrames(count: number): void {
        const record = frameRecord();
        for (let i = 0; i < count; i += 1) {
            elapsedMs += FRAME_MS;
            record.run({
                timestamp: elapsedMs,
                timeSincePreviousFrame: FRAME_MS,
                timeSinceFirstFrame: elapsedMs,
            });
        }
    }

    it('keeps -54 dBFS identical to idle and responds to speech', () => {
        const input = openWriter('input');
        mount();
        drive(input, 0);
        runFrames(90);
        const idle = { level: energy!.level.get(), history: [...energy!.history.get()] };
        const frame = (theme: 'light' | 'dark') => {
            const geometry = resolveVoiceMarkGeometry({ size: 26, theme, pose: 'ready' });
            const dots: number[][] = [];
            drawPlanetMarkFrame(geometry, geometry, 1, 1, energy!.level.get(), energy!.flow.get(), (...dot) => dots.push(dot));
            return dots;
        };
        const idleFrames = { light: frame('light'), dark: frame('dark') };
        drive(input, 0.002);
        runFrames(90);
        expect(energy!.level.get()).toBe(idle.level);
        expect(energy!.history.get()).toEqual(idle.history);
        expect(frameRecord().handle.isActive).toBe(false);
        expect(frame('light')).toEqual(idleFrames.light);
        expect(frame('dark')).toEqual(idleFrames.dark);
        drive(input, 0.04);
        runFrames(90);
        expect(energy!.level.get()).toBeGreaterThan(0.03);
        for (const theme of ['light', 'dark'] as const) {
            const dots = frame(theme);
            expect(dots).toHaveLength(116);
            const reach = Math.max(...dots.map(([x, y]) => Math.hypot(x! - 13, y! - 13)));
            expect(reach).toBeCloseTo(20.1, 1);
        }
    });

    it('drives the envelope from the real microphone channel, not a synthetic source', () => {
        const input = openWriter('input');
        mount();
        drive(input, 1);
        runFrames(90);

        // The store's own smoothed level is the only honest target. A synthesized
        // envelope lands somewhere else entirely and never reaches the ceiling.
        expect(voiceRuntimeLevelStore.getSnapshot().inputLevel).toBeGreaterThan(0.99);
        expect(energy!.level.get()).toBeGreaterThan(0.95);
        expect(energy!.flow.get()).toBeLessThan(-0.9);
    });

    it('falls silent when the microphone does', () => {
        const input = openWriter('input');
        mount();
        drive(input, 1);
        runFrames(90);

        act(() => {
            input.reset();
        });
        // Long enough for the τ_release envelope to reach the epsilon floor: the
        // meter must reach a true zero, not hover at a visible sliver forever.
        runFrames(180);

        expect(energy!.level.get()).toBe(0);
        expect(frameRecord().handle.isActive).toBe(false);
    });

    it('keeps a silent open mic still and wakes for actual audio without timer breath', () => {
        const input = openWriter('input');
        mount();
        expect(frameRecord().handle.isActive).toBe(false);
        drive(input, 1);
        expect(frameRecord().handle.isActive).toBe(true);
        runFrames(90);
        expect(energy!.level.get()).toBeGreaterThan(0.95);
        expect(energy!.respiration.get()).toBe(0);
        expect(energy!.arrival.get()).toBe(0);
    });

    it('reflects silent microphone ownership changes without waking the audio clock', () => {
        mount();
        expect(energy!.sourceActive.get()).toBe(0);
        const input = openWriter('input');
        expect(energy!.sourceActive.get()).toBe(1);
        expect(frameRecord().handle.isActive).toBe(false);
        act(() => { input.close(); });
        expect(energy!.sourceActive.get()).toBe(0);
    });

    it('does not fabricate a reduced-motion amplitude or hidden presentation work', () => {
        const input = openWriter('input');
        setReducedMotionPreferenceOverride(true);
        mount();
        expect(energy!.level.get()).toBe(0);
        expect(frameRecord().handle.isActive).toBe(false);
        act(() => {
            setReducedMotionPreferenceOverride(false);
            appState.emit('background');
        });
        drive(input, 1);
        expect(frameRecord().handle.isActive).toBe(false);
        expect(energy!.level.get()).toBe(0);
    });

    it('wakes again after silence without a new attempt and keeps muted playback independent', () => {
        const input = openWriter('input');
        const output = openWriter('output');
        mount();
        drive(input, 1);
        runFrames(90);
        act(() => { input.reset(); });
        runFrames(180);
        expect(frameRecord().handle.isActive).toBe(false);

        drive(input, 1);
        expect(frameRecord().handle.isActive).toBe(true);
        runFrames(90);
        expect(energy!.level.get()).toBeGreaterThan(0.95);
        act(() => { input.close(); });
        drive(output, 1);
        runFrames(90);
        expect(energy!.flow.get()).toBeGreaterThan(0.9);
        expect(energy!.level.get()).toBeGreaterThan(0.95);
    });

    it('crosses onto JS once per settle and leaves no frame work in sustained silence', () => {
        const pendingJs: Array<() => void> = [];
        nativeScheduler.pendingJs = pendingJs;
        const input = openWriter('input');
        mount();
        drive(input, 1);
        runFrames(10);
        act(() => input.reset());
        runFrames(180);
        expect(pendingJs).toHaveLength(1);

        // A fresh sample wins if JS handles the silence observation late.
        drive(input, 1);
        runFrames(10);
        act(() => pendingJs.shift()?.());
        expect(frameRecord().handle.isActive).toBe(true);

        act(() => input.reset());
        runFrames(180);
        expect(pendingJs).toHaveLength(1);
        act(() => pendingJs.shift()?.());
        expect(frameRecord().handle.isActive).toBe(false);
        runFrames(180);
        expect(pendingJs).toHaveLength(0);
    });

    it('pauses ongoing presentation when hidden and resumes the same real audio', () => {
        const input = openWriter('input');
        mount();
        drive(input, 1);
        runFrames(90);
        const lastVisibleClock = energy!.clock.get();
        act(() => { appState.emit('background'); });
        expect(frameRecord().handle.isActive).toBe(false);
        expect(energy!.level.get()).toBe(0);
        runFrames(60);
        expect(energy!.clock.get()).toBe(lastVisibleClock);
        expect(voiceRuntimeLevelStore.getSnapshot().inputLevel).toBeGreaterThan(0.99);

        act(() => { appState.emit('active'); });
        expect(frameRecord().handle.isActive).toBe(true);
        runFrames(90);
        expect(energy!.level.get()).toBeGreaterThan(0.95);
    });

    it('does not synthesize energy merely because no runtime is attached', () => {
        act(() => {
            tree = renderer.create(<VoiceEnergyProvider state={LISTENING}><EnergyProbe /></VoiceEnergyProvider>);
        });
        expect(frameRecord().handle.isActive).toBe(false);
        expect(energy!.level.get()).toBe(0);
        expect(energy!.respiration.get()).toBe(0);
        expect(energy!.arrival.get()).toBe(0);
    });

    it('does not commit a React update per audio write', () => {
        // The provider is mounted around the whole app, so a re-render per
        // published sample would be 30 Hz of React work app-wide. The store
        // publishes on every write; only *opening or closing* a source may
        // reach React. Writes are split across separate `act()` calls because a
        // single batch collapses to one commit and proves nothing (§16.1).
        const input = openWriter('input');
        let commits = 0;
        act(() => {
            tree = renderer.create(
                <React.Profiler id="voice-energy" onRender={() => { commits += 1; }}>
                    <VoiceEnergyProvider
                        state={LISTENING}
                        activation={{ providerReady: true, attemptActive: true, micCaptureActive: true }}
                    >
                        <EnergyProbe />
                    </VoiceEnergyProvider>
                </React.Profiler>,
            );
        });

        // Audio↔silence crossings legitimately wake/pause the shared owner.
        // Keep this passage nonzero so only sample-by-sample churn is measured.
        drive(input, 1);
        const baseline = commits;
        expect(baseline).toBeGreaterThan(0);
        for (let i = 0; i < 100; i += 1) {
            act(() => {
                input.write((i % 50 + 1) / 50);
            });
        }

        expect(commits - baseline).toBe(0);
    });

    it('settles back to still when the attempt ends', () => {
        // §2.4a: "Attempt ends → settles back to still." Stopping the clock is
        // not the same as being still: `level` and `flow` are written only by
        // the worklet, so a shape that was mid-syllable when the last channel
        // closed stays frozen at that amplitude — a planet stuck half-inflated,
        // pointing inward, for as long as the surface is on screen.
        const input = openWriter('input');
        mount();
        drive(input, 1);
        runFrames(90);
        expect(energy!.level.get()).toBeGreaterThan(0.9);
        expect(energy!.flow.get()).toBeLessThan(-0.9);

        act(() => {
            input.close();
        });
        endAttempt();

        expect(frameRecord().handle.isActive).toBe(false);
        expect(energy!.level.get()).toBe(0);
        expect(energy!.flow.get()).toBe(0);
        expect(energy!.sourceActive.get()).toBe(0);
        expect(energy!.history.get().every((slot) => slot === 0)).toBe(true);
    });

    it('shows a quiet microphone between replies while playback stays open', () => {
        const output = openWriter('output');
        const input = openWriter('input');
        mount();
        drive(output, 1);
        runFrames(60);
        expect(energy!.flow.get()).toBeGreaterThan(0.5);

        drive(output, 0, 40);
        drive(input, 0.05, 40);
        runFrames(60);
        expect(energy!.level.get()).toBeGreaterThan(0.02);
        expect(energy!.flow.get()).toBeLessThan(-0.5);
    });

    it('travels outward while only the playback channel is open', () => {
        const output = openWriter('output');
        mount();
        drive(output, 1);
        runFrames(120);

        expect(energy!.level.get()).toBeGreaterThan(0.95);
        expect(energy!.flow.get()).toBeGreaterThan(0.9);
    });

    it('keeps the user\'s own energy during barge-in instead of hiding it', () => {
        // The moment the user speaks over the assistant is when inward motion
        // carries the most meaning, so a plain "output wins" rule is wrong.
        const output = openWriter('output');
        const input = openWriter('input');
        mount();
        drive(output, 1);
        drive(input, 1);
        runFrames(120);

        expect(energy!.flow.get()).toBeLessThan(-0.9);
    });

    it('holds the inward selection through a dip, instead of flickering channel', () => {
        const output = openWriter('output');
        const input = openWriter('input');
        mount();
        drive(output, 1);
        drive(input, 0.4);
        runFrames(60);
        expect(energy!.flow.get()).toBeLessThan(-0.5);

        // A quiet syllable boundary: below the level that *engages* the input
        // channel, above the level that releases it. Without hysteresis a duplex
        // passage flips channel frame to frame and the meter jumps to the loud
        // playback amplitude.
        drive(input, 0.05, 40);
        runFrames(60);

        expect(energy!.level.get()).toBeLessThan(0.2);
        expect(energy!.flow.get()).toBeLessThan(-0.5);
    });
});
