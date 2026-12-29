import * as React from 'react';
import { welcomePlanetPose } from '@happier-dev/brand/planet-placement';
import { glyphFieldDurationS, glyphFrame } from '@happier-dev/brand/glyph-scene';
import { Text, TextInput, View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { FirstOpenContentLayout, FirstOpenWelcomeEpoch } from '@/components/onboarding/firstOpen/FirstOpenWelcomeModelContext';
import { AuthRouteStepFrame } from '@/components/onboarding/ui/AuthRouteStepFrame';
import { GlyphSurface, type GlyphSurfaceProps } from '@/components/atmosphere/glyph/GlyphSurface';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { PasswordField } from '@/components/account/auth/emailPassword/PasswordField';
import { FIELD_BOX_METRICS } from '@/components/ui/forms/fieldBox';

import { STEP_FIELD_HEIGHT_PX } from './StepFormParts';
import { UnauthenticatedSplitShell } from './UnauthenticatedSplitShell';
import type { UnauthShellLayout } from './useUnauthShellLayout';

const deviceState = vi.hoisted(() => ({
    safeAreaInsets: { top: 0, bottom: 0, left: 0, right: 0 },
    width: 1000,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        useWindowDimensions: () => ({ width: deviceState.width, height: 800, scale: 1, fontScale: 1 }),
    });
});

// Vitest uses the source fallback without Metro's web-extension precedence.
vi.mock('@/components/atmosphere/glyph/GlyphSurface', async () =>
    await vi.importActual('@/components/atmosphere/glyph/GlyphSurface.web'));

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('@/text/index', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('@/text/i18n', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('react-native-safe-area-context', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native-safe-area-context')>();
    return { ...actual, useSafeAreaInsets: () => deviceState.safeAreaInsets };
});

// Stub the asset import — the JPG never resolves through Vitest's transformer.
vi.mock('@/assets/onboarding/planet-dark.jpg', () => ({ default: 'planet-dark.jpg' }));
vi.mock('@/assets/onboarding/planet-light.jpg', () => ({ default: 'planet-light.jpg' }));
vi.mock('@/assets/images/logotype-light.png', () => ({ default: 'logotype-light.png' }));

vi.mock('@/agents/registry/AgentIcon', () => ({
    AgentIcon: (props: Record<string, unknown>) => React.createElement('AgentIcon', props),
}));

const initialStorageState = storage.getState();

function setLayoutFixture(layout: UnauthShellLayout) {
    deviceState.width = layout === 'desktop' ? 1000 : 390;
}

function FakeBody(props: { label: string }) {
    return <Text testID="fake-step-body">{props.label}</Text>;
}

function RecoveryDraft() {
    const [value, setValue] = React.useState('');
    return <TextInput testID="recovery-draft" value={value} onChangeText={setValue} />;
}

function flattenStyle(style: unknown): Record<string, unknown> {
    if (typeof style === 'function') {
        return flattenStyle((style as (state: { pressed: boolean }) => unknown)({ pressed: false }));
    }
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
    }
    if (style && typeof style === 'object') {
        return style as Record<string, unknown>;
    }
    return {};
}

/** The drawn heights of the bordered field boxes under a probe: every field box draws its 1 px border. */
function drawnFieldHeights(probe: { findAll: (predicate: (node: { type: unknown; props: Record<string, unknown> }) => boolean) => Array<{ props: Record<string, unknown> }> } | null): number[] {
    if (!probe) return [];
    return probe.findAll((node) => typeof node.type === 'string' && flattenStyle(node.props.style).borderWidth === FIELD_BOX_METRICS.borderWidthPx
        && typeof flattenStyle(node.props.style).minHeight === 'number')
        .map((node) => Number(flattenStyle(node.props.style).minHeight));
}

function StepFields() {
    return (
        <>
            <View testID="probe-link"><FieldTextInput value="" onChangeText={() => {}} accessibilityLabel="Pairing link" monospace /></View>
            <View testID="probe-address"><FieldTextInput value="" onChangeText={() => {}} accessibilityLabel="Your Home's address" monospace placeholderIsValue textAlign="center" /></View>
            <View testID="probe-password"><PasswordField testID="password" label="Password" value="" onChangeText={() => {}} autoComplete="current-password" /></View>
            <View testID="probe-select"><ValueFieldSelect testID="auth-method" label="Authentication method" items={[{ id: 'agent', title: 'SSH agent' }]} selectedId="agent" onSelect={() => {}} fill /></View>
        </>
    );
}

describe('UnauthenticatedSplitShell', () => {
    beforeEach(() => {
        storage.setState(initialStorageState, true);
        deviceState.safeAreaInsets = { top: 0, bottom: 0, left: 0, right: 0 };
    });
    afterEach(() => { standardCleanup(); storage.setState(initialStorageState, true); });

    it('keeps the signed-out recovery body mounted when credentials publish before the landing', async () => {
        setLayoutFixture('desktop');
        const content = (token?: string) => (
            <InjectedAuthProvider credentials={token ? { token } : null}>
                <AuthRouteStepFrame testID="restore-manual" title="Restore your Home">
                    <RecoveryDraft />
                </AuthRouteStepFrame>
            </InjectedAuthProvider>
        );
        const screen = await renderScreen(content());
        await act(async () => { screen.findByTestId('recovery-draft')!.props.onChangeText('in-progress recovery draft'); });
        await screen.update(content('authenticated'));

        expect(screen.findByTestId('unauth-shell-workflow-pane')).toBeTruthy();
        expect(screen.findByTestId('recovery-draft')!.props.value).toBe('in-progress recovery draft');
        await screen.unmount();
    });

    it('keeps an in-progress recovery draft when resizing between phone and desktop', async () => {
        setLayoutFixture('compact');
        const content = () => (
            <UnauthenticatedSplitShell
                stepId="restore"
                isWelcomeStep={false}
            >
                <RecoveryDraft />
            </UnauthenticatedSplitShell>
        );
        const screen = await renderScreen(content());
        await act(async () => {
            screen.findByTestId('recovery-draft')!.props.onChangeText('in-progress pairing link');
        });
        await act(async () => { setLayoutFixture('desktop'); });
        await screen.update(content());
        expect(screen.findByTestId('recovery-draft')!.props.value).toBe('in-progress pairing link');
        await act(async () => { setLayoutFixture('compact'); });
        await screen.update(content());
        expect(screen.findByTestId('recovery-draft')!.props.value).toBe('in-progress pairing link');
        await screen.unmount();
    });

    it('keeps the workflow pane shrinkable so nested setup and restore scroll views can scroll', async () => {
        setLayoutFixture('desktop');
        const screen = await renderScreen(
            <UnauthenticatedSplitShell
                stepId="relay_select"
                isWelcomeStep={false}
            >
                <FakeBody label="relay" />
            </UnauthenticatedSplitShell>,
        );

        const workflowPane = screen.findByTestId('unauth-shell-workflow-pane');
        expect(flattenStyle(workflowPane?.props.style).minHeight).toBe(0);
    });

    // Direction A: one column over the welcome atmosphere at every width, no split brand pane and no phone prelude.
    it.each(['desktop', 'compact'] as const)('draws the welcome atmosphere behind the one workflow column (%s)', async (layout) => {
        setLayoutFixture(layout);
        const screen = await renderScreen(
            <UnauthenticatedSplitShell stepId="welcome" isWelcomeStep>
                <FakeBody label="Welcome body" />
            </UnauthenticatedSplitShell>,
        );
        expect(screen.findAllHostsByTestId('welcome-atmosphere')).toHaveLength(1);
        expect(screen.findAllHostsByTestId('unauth-shell-workflow-pane')).toHaveLength(1);
        expect(screen.findAllHostsByTestId('welcome-mobile-wordmark')).toHaveLength(1);
    });

    it('softens the real field beneath the measured workflow column', async () => {
        setLayoutFixture('desktop');
        const screen = await renderScreen(
            <UnauthenticatedSplitShell stepId="welcome" isWelcomeStep>
                <FakeBody label="Welcome body" />
            </UnauthenticatedSplitShell>,
        );
        try {
            const view = { width: 1000, height: 800 };
            await act(async () => {
                screen.findHostByTestId('welcome-atmosphere')?.props.onLayout({ nativeEvent: { layout: view } });
                // Beside the sampled columns, so it softens none of them yet.
                screen.findHostByTestId('unauth-shell-step-transition')?.props.onLayout?.({
                    nativeEvent: { layout: { x: 900, y: 200, width: 1, height: 230 } },
                });
            });
            const sampleMask = () => {
                const { scene } = screen.findByType(GlyphSurface).props as GlyphSurfaceProps;
                const layers = typeof scene === 'function' ? scene(0) : scene;
                return glyphFrame({ view: { w: view.width, h: view.height }, dpr: 1, theme: 'dark', layers }).field!.mask;
            };
            const before = sampleMask();
            await act(async () => {
                screen.findHostByTestId('unauth-shell-step-transition')?.props.onLayout?.({
                    nativeEvent: { layout: { x: 250, y: 200, width: 500, height: 230 } },
                });
            });
            const after = sampleMask();
            const summedAlpha = (mask: typeof before, firstCol: number, lastCol: number) => {
                let alpha = 0;
                for (let row = 10; row < 38; row++) {
                    for (let col = firstCol; col < lastCol; col++) alpha += mask.rgba[(row * mask.width + col) * 4 + 3]!;
                }
                return alpha;
            };
            expect(summedAlpha(before, 25, 55)).toBeGreaterThan(0);
            expect(summedAlpha(after, 25, 55)).toBeLessThan(summedAlpha(before, 25, 55) / 2);
            expect(summedAlpha(after, 0, 7)).toBe(summedAlpha(before, 0, 7));
        } finally {
            await screen.unmount();
        }
    });

    it('starts the Welcome planet below its measured column in a low window, on its first frame and in the opening alike', async () => {
        setLayoutFixture('desktop');
        const opening: Array<number | undefined> = [];
        const entry = (stepId: string, isWelcomeStep: boolean) => (
            <FirstOpenContentLayout.Provider value={(_event, _pose, minLimb) => { opening.push(minLimb); }}>
                <UnauthenticatedSplitShell stepId={stepId} isWelcomeStep={isWelcomeStep}>
                    <FakeBody label={stepId} />
                </UnauthenticatedSplitShell>
            </FirstOpenContentLayout.Provider>
        );
        const screen = await renderScreen(entry('welcome', true));
        const layOut = (testID: string, layout: Readonly<Record<string, number>>) => act(async () => {
            screen.findHostByTestId(testID)?.props.onLayout?.({ nativeEvent: { layout } });
        });
        const limb = (view: Readonly<{ width: number; height: number }>) => {
            const { scene } = screen.findByType(GlyphSurface).props as GlyphSurfaceProps;
            const layers = typeof scene === 'function' ? scene(0) : scene;
            const { disc } = glyphFrame({ view: { w: view.width, h: view.height }, dpr: 1, theme: 'dark', layers }).body!;
            return disc.cy - disc.R;
        };
        try {
            const low = { width: 1280, height: 577 };
            await layOut('welcome-atmosphere', low);
            // No planet stands at the window's share before the column says where it ends.
            expect(screen.findAllByType(GlyphSurface)).toHaveLength(0);
            await layOut('unauth-shell-step-transition', { x: 390, y: 110, width: 500, height: 308 });
            const lowLimb = limb(low);
            expect(lowLimb).toBeGreaterThan(418 + 16);
            expect(opening).toHaveLength(1);
            expect(opening[0]).toBeCloseTo(lowLimb, 6);

            // A taller window has room, so the planet takes its share of it.
            const normal = { width: 1440, height: 900 };
            await layOut('welcome-atmosphere', normal);
            await layOut('unauth-shell-step-transition', { x: 470, y: 247, width: 500, height: 308 });
            expect(limb(normal)).toBeCloseTo(welcomePlanetPose('welcome', normal).limb, 6);

            // Lower at the same width, the column keeps its size and only moves: the space above it reports that.
            const lower = { width: 1440, height: 640 };
            await act(async () => {
                screen.findHostByTestId('welcome-atmosphere')?.props.onLayout({ nativeEvent: { layout: lower } });
                screen.findHostByTestId('unauth-shell-welcome-lead')?.props.onLayout?.({ nativeEvent: { layout: { x: 32, y: 40, width: 1376, height: 92 } } });
            });
            expect(limb(lower)).toBeCloseTo(lowLimb + (132 - 110), 6);

            // A later step's column fills the window and never places the planet.
            await screen.update(entry('approve', false));
            await layOut('welcome-atmosphere', low);
            await layOut('unauth-shell-step-transition', { x: 390, y: 96, width: 500, height: 453 });
            expect(limb(low)).toBeCloseTo(welcomePlanetPose('deep', low).limb, 6);
            expect(opening.at(-1)).toBeUndefined();
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        // The column ends with the Home door (40 px); the last words stand above it.
        ['a short phone', { width: 375, height: 667 }, { y: 88, height: 469 }, 517],
        ['a phone with room', { width: 390, height: 844 }, { y: 160, height: 468 }, welcomePlanetPose('welcome', { width: 390, height: 844 }, { phone: true }).limb],
    ] as const)('keeps the Welcome planet below the last words on %s', async (_case, view, column, expected) => {
        setLayoutFixture('compact');
        const screen = await renderScreen(<UnauthenticatedSplitShell stepId="welcome" isWelcomeStep><FakeBody label="Welcome body" /></UnauthenticatedSplitShell>);
        try {
            await act(async () => { screen.findHostByTestId('welcome-atmosphere')?.props.onLayout({ nativeEvent: { layout: view } }); });
            // The phone's column is measured on the frame around the step.
            const step = screen.findHostByTestId('unauth-shell-step-transition');
            let frame = step?.parent;
            while (frame && typeof frame.props.onLayout !== 'function') frame = frame.parent;
            await act(async () => { frame?.props.onLayout({ nativeEvent: { layout: { x: 16, width: view.width - 32, ...column } } }); });
            const { scene } = screen.findByType(GlyphSurface).props as GlyphSurfaceProps;
            const layers = typeof scene === 'function' ? scene(0) : scene;
            const { disc } = glyphFrame({ view: { w: view.width, h: view.height }, dpr: 1, theme: 'dark', layers }).body!;
            expect(disc.cy - disc.R).toBeCloseTo(expected, 6);
        } finally {
            await screen.unmount();
        }
    });

    it('glides the Welcome planet when a notice under the column goes, and holds it still while the opening lands', async () => {
        setLayoutFixture('desktop');
        setReducedMotionPreferenceOverride(false);
        const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
        const entry = (epoch: number | null) => (
            <FirstOpenWelcomeEpoch.Provider value={epoch}>
                <UnauthenticatedSplitShell stepId="welcome" isWelcomeStep><FakeBody label="Welcome body" /></UnauthenticatedSplitShell>
            </FirstOpenWelcomeEpoch.Provider>
        );
        const screen = await renderScreen(entry(null));
        const low = { width: 1280, height: 577 };
        const column = (height: number) => act(async () => {
            screen.findHostByTestId('unauth-shell-step-transition')?.props.onLayout?.({ nativeEvent: { layout: { x: 390, y: 110, width: 500, height } } });
        });
        const surface = () => screen.findByType(GlyphSurface).props as GlyphSurfaceProps;
        const limb = (seconds: number) => {
            const { scene } = surface();
            const layers = typeof scene === 'function' ? scene(seconds) : scene;
            const { disc } = glyphFrame({ view: { w: low.width, h: low.height }, dpr: 1, theme: 'dark', layers }).body!;
            return disc.cy - disc.R;
        };
        try {
            await act(async () => { screen.findHostByTestId('welcome-atmosphere')?.props.onLayout({ nativeEvent: { layout: low } }); });
            await column(368);
            await act(async () => { surface().onReady?.('ready'); });
            const withNotice = limb(0);
            await column(308);
            expect(limb(0)).toBeCloseTo(withNotice, 6);
            expect(limb(0.3)).toBeLessThan(withNotice);
            expect(limb(3)).toBeCloseTo(withNotice - 60, 6);

            // The opening falls to the place its first layout gave; the change shows once it has handed over, as a glide.
            await screen.update(entry(1000));
            await column(368);
            expect(limb(3)).toBeCloseTo(withNotice - 60, 6);
            await screen.update(entry(null));
            expect(limb(0)).toBeCloseTo(withNotice - 60, 6);
            expect(limb(3)).toBeCloseTo(withNotice, 6);
        } finally {
            await screen.unmount();
            clock.mockRestore();
            setReducedMotionPreferenceOverride(null);
        }
    });

    it('eases a step pose and renews the same field calm window even when the next pose is identical', async () => {
        setLayoutFixture('desktop');
        setReducedMotionPreferenceOverride(false);
        const clock = vi.spyOn(performance, 'now').mockReturnValue(1000);
        const entry = (stepId: string, isWelcomeStep = false) => (
            <UnauthenticatedSplitShell stepId={stepId} isWelcomeStep={isWelcomeStep}>
                <FakeBody label={stepId} />
            </UnauthenticatedSplitShell>
        );
        const screen = await renderScreen(entry('welcome', true));
        try {
            const view = { width: 1000, height: 800 };
            await act(async () => {
                screen.findHostByTestId('welcome-atmosphere')?.props.onLayout({ nativeEvent: { layout: view } });
                screen.findHostByTestId('unauth-shell-step-transition')?.props.onLayout?.({
                    nativeEvent: { layout: { x: 250, y: 200, width: 500, height: 230 } },
                });
            });
            const surface = () => screen.findByType(GlyphSurface).props as GlyphSurfaceProps;
            const centreY = (seconds: number) => {
                const { scene } = surface();
                const layers = typeof scene === 'function' ? scene(seconds) : scene;
                return glyphFrame({ view: { w: view.width, h: view.height }, dpr: 1, theme: 'dark', layers }).body!.disc.cy;
            };
            await act(async () => { surface().onReady?.('ready'); });
            const welcomeY = centreY(0);
            // The page's own arrival calms first.
            await act(async () => {
                const arrival = surface().motion;
                if (arrival?.kind === 'field-calm') arrival.onSettled?.();
            });
            expect(surface().motion).toBeNull();
            await screen.update(entry('approve'));
            const first = surface().motion;
            expect(first?.kind).toBe('field-calm');
            expect(centreY(0)).toBe(welcomeY);
            expect(centreY(0.23)).toBeGreaterThan(welcomeY);
            expect(centreY(0.23)).toBeLessThan(welcomeY + (centreY(1) - welcomeY) / 4);
            expect(centreY(0.46)).toBeGreaterThan(welcomeY);
            expect(centreY(0.46)).toBeLessThan(centreY(1));

            clock.mockReturnValue(2200);
            const approveY = centreY(1.2);
            await screen.update(entry('restore'));
            const second = surface().motion;
            expect(second).toMatchObject({ kind: 'field-calm', epoch: 1000 });
            expect(second?.kind === 'field-calm' && second.readDurationS?.()).toBeCloseTo(1.2 + glyphFieldDurationS);
            expect(centreY(1.2)).toBe(approveY);

            await act(async () => setReducedMotionPreferenceOverride(true));
            await screen.update(entry('welcome', true));
            expect(surface().motion).toBeNull();
            expect(centreY(0)).toBe(welcomeY);
        } finally {
            await screen.unmount();
            clock.mockRestore();
            setReducedMotionPreferenceOverride(null);
        }
    });

    it('keeps mobile workflow content inside native safe areas and stretches transitioned content', async () => {
        setLayoutFixture('compact');
        deviceState.safeAreaInsets = { top: 44, bottom: 34, left: 0, right: 0 };

        const screen = await renderScreen(
            <UnauthenticatedSplitShell
                stepId="auth_restore"
                isWelcomeStep={false}
                onBack={() => {}}
            >
                <FakeBody label="restore" />
            </UnauthenticatedSplitShell>,
        );

        const workflowScroll = screen.findByTestId('unauth-shell-workflow-scroll');
        const workflowStyle = flattenStyle(workflowScroll?.props.contentContainerStyle);
        // The column starts under the phone's Back row (12 + the 44 px Back well + 8), inside the 44 px safe top.
        expect(workflowStyle.paddingTop).toBe(108);
        expect(workflowStyle.paddingBottom).toBe(62);

        const transitionHost = screen.findByTestId('unauth-shell-step-transition');
        expect(flattenStyle(transitionHost?.props.style)).toMatchObject({ flex: 1, minHeight: 0 });
        expect(screen.findAllByTestId('fake-step-body')).toHaveLength(1);
    });

    it('lets scanner-style mobile workflow steps render full-bleed without shell padding', async () => {
        setLayoutFixture('compact');
        deviceState.safeAreaInsets = { top: 44, bottom: 34, left: 0, right: 0 };

        const screen = await renderScreen(
            <UnauthenticatedSplitShell
                stepId="auth_restore"
                isWelcomeStep={false}
                workflowPresentation="fullBleed"
            >
                <FakeBody label="restore" />
            </UnauthenticatedSplitShell>,
        );

        const workflowScroll = screen.findByTestId('unauth-shell-workflow-scroll');
        const workflowStyle = flattenStyle(workflowScroll?.props.contentContainerStyle);
        expect(workflowStyle.paddingTop).toBe(0);
        expect(workflowStyle.paddingRight).toBe(0);
        expect(workflowStyle.paddingBottom).toBe(0);
        expect(workflowStyle.paddingLeft).toBe(0);
    });

    it('renders WelcomeFooterLinks only when isWelcomeStep is true', async () => {
        setLayoutFixture('desktop');
        const screenWelcome = await renderScreen(
            <UnauthenticatedSplitShell
                stepId="welcome"
                isWelcomeStep
            >
                <FakeBody label="welcome" />
            </UnauthenticatedSplitShell>,
        );
        expect(screenWelcome.findByTestId('welcome-footer-links')).toBeTruthy();

        const screenOther = await renderScreen(
            <UnauthenticatedSplitShell
                stepId="auth_restore"
                isWelcomeStep={false}
            >
                <FakeBody label="restore" />
            </UnauthenticatedSplitShell>,
        );
        expect(screenOther.findAllByTestId('welcome-footer-links')).toEqual([]);
    });

    it('puts the footer accessory at the end of the welcome help row and in the same bottom-right slot on later steps, never over the content', async () => {
        for (const layout of ['desktop', 'compact'] as const) {
            setLayoutFixture(layout);
            const accessory = <Text testID="footer-accessory">updates</Text>;
            const welcome = await renderScreen(
                <UnauthenticatedSplitShell
                    stepId="welcome"
                    isWelcomeStep
                    footerAccessory={accessory}
                >
                    <FakeBody label="welcome" />
                </UnauthenticatedSplitShell>,
            );
            const helpRow = welcome.findByTestId('welcome-footer-links');
            expect(helpRow?.findAll((node) => node.props?.testID === 'footer-accessory').length).toBeGreaterThan(0);
            expect(welcome.findAllByTestId('unauth-shell-footer-accessory')).toEqual([]);
            await welcome.unmount();

            const later = await renderScreen(
                <UnauthenticatedSplitShell
                    stepId="auth_restore"
                    isWelcomeStep={false}
                    footerAccessory={accessory}
                    onBack={() => {}}
                >
                    <FakeBody label="restore" />
                </UnauthenticatedSplitShell>,
            );
            const slot = later.findByTestId('unauth-shell-footer-accessory');
            expect(slot?.findAll((node) => node.props?.testID === 'footer-accessory').length).toBeGreaterThan(0);
            // After the step's column, right-aligned in its scroll: its own row, never over a title.
            const slotStyle = flattenStyle(slot?.props.style);
            expect(slotStyle.position).toBeUndefined();
            expect(slotStyle.justifyContent).toBe('flex-end');
            const column = later.findByTestId('unauth-shell-workflow-pane');
            const order = column
                ?.findAll((node) => (
                    node.props?.testID === 'unauth-shell-step-transition'
                    || node.props?.testID === 'unauth-shell-footer-accessory'
                ))
                .map((node) => node.props.testID)
                .filter((testID, index, all) => all.indexOf(testID) === index);
            expect(order).toEqual(['unauth-shell-step-transition', 'unauth-shell-footer-accessory']);
            await later.unmount();
        }
    });

    it('gives a step\'s column the whole window, scrolling over the planet with its actions never faded', async () => {
        for (const layout of ['desktop', 'compact'] as const) {
            setLayoutFixture(layout);
            const screen = await renderScreen(
                <UnauthenticatedSplitShell stepId="host_relay_remote" isWelcomeStep={false} footerAccessory={<Text testID="footer-accessory">updates</Text>}>
                    <FakeBody label="ssh form" />
                </UnauthenticatedSplitShell>,
            );
            const scroll = screen.findHostByTestId('unauth-shell-workflow-scroll');
            // Nothing but the scroll column takes the pane's height: no band held back over the planet, and the
            // corner control scrolls with the column instead of reserving a strip under it.
            expect(screen.findAllByTestId('unauth-shell-planet-band')).toEqual([]);
            expect(scroll?.findAll((node) => node.props?.testID === 'footer-accessory').length).toBeGreaterThan(0);
            const scrollStyle = flattenStyle(scroll?.props.style);
            expect(scrollStyle.flex).toBe(1);
            // No edge mask: a step's last control is never drawn through a fade.
            expect(JSON.stringify(scrollStyle)).not.toMatch(/mask/i);
            await screen.unmount();
        }
    });

    it('stands every field of a step at one height, its call to action\'s, while the same fields keep the page control height elsewhere', async () => {
        for (const layout of ['desktop', 'compact'] as const) {
            setLayoutFixture(layout);
            const screen = await renderScreen(
                <UnauthenticatedSplitShell stepId="auth_restore" isWelcomeStep={false}>
                    <StepFields />
                </UnauthenticatedSplitShell>,
            );
            for (const probe of ['probe-link', 'probe-address', 'probe-password', 'probe-select']) {
                expect({ probe, heights: drawnFieldHeights(screen.findHostByTestId(probe) as never) }).toEqual({ probe, heights: [STEP_FIELD_HEIGHT_PX] });
            }
            await screen.unmount();
        }
        const page = await renderScreen(<StepFields />);
        for (const probe of ['probe-link', 'probe-address', 'probe-select']) {
            expect(drawnFieldHeights(page.findHostByTestId(probe) as never)).toEqual([FIELD_BOX_METRICS.minHeightPx]);
        }
        await page.unmount();
    });

    it('renders no footer accessory slot when the host passes none', async () => {
        setLayoutFixture('desktop');
        const screen = await renderScreen(
            <UnauthenticatedSplitShell
                stepId="auth_restore"
                isWelcomeStep={false}
            >
                <FakeBody label="restore" />
            </UnauthenticatedSplitShell>,
        );
        expect(screen.findAllByTestId('unauth-shell-footer-accessory')).toEqual([]);
    });

    it('renders BackChevron only when onBack is provided', async () => {
        setLayoutFixture('desktop');
        const onBack = vi.fn();
        const screenWithBack = await renderScreen(
            <UnauthenticatedSplitShell
                stepId="auth_restore"
                isWelcomeStep={false}
                onBack={onBack}
            >
                <FakeBody label="restore" />
            </UnauthenticatedSplitShell>,
        );
        expect(screenWithBack.findByTestId('unauth-shell-back-chevron')).toBeTruthy();
        const backRow = screenWithBack.findByTestId('unauth-shell-back-row');
        expect(backRow).toBeTruthy();
        expect(flattenStyle(backRow?.props.style)).toMatchObject({
            position: 'absolute',
            zIndex: 1,
        });
        screenWithBack.pressByTestId('unauth-shell-back-chevron');
        expect(onBack).toHaveBeenCalledTimes(1);

        const screenNoBack = await renderScreen(
            <UnauthenticatedSplitShell
                stepId="welcome"
                isWelcomeStep
            >
                <FakeBody label="welcome" />
            </UnauthenticatedSplitShell>,
        );
        expect(screenNoBack.findAllByTestId('unauth-shell-back-chevron')).toEqual([]);
    });

    it('does not expose the focused Home as a welcome auth authority and keeps footer links at their design size', async () => {
        setLayoutFixture('desktop');
        const screen = await renderScreen(
            <UnauthenticatedSplitShell
                stepId="welcome"
                isWelcomeStep
            >
                <FakeBody label="welcome" />
            </UnauthenticatedSplitShell>,
        );

        expect(screen.findAllByTestId('welcome-footer-relay-action')).toEqual([]);
        for (const testID of [
            'welcome-footer-github-action',
            'welcome-footer-discord-action',
            'welcome-footer-docs-action',
        ]) {
            // A touch target is a hit area, not a drawn size: the links keep their design size.
            const style = flattenStyle(screen.findByTestId(testID)?.props.style);
            expect(style.minWidth).toBeUndefined();
            expect(style.minHeight).toBeUndefined();
        }
    });
});
