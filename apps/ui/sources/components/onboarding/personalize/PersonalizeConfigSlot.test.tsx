import * as React from 'react';
import { type ReactTestInstance } from 'react-test-renderer';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Text } from '@/components/ui/text/Text';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { personalizeLayoutTokens } from './personalizeLayoutTokens';
import type { OnboardingWizardController } from '../surfaces/useOnboardingWizardController';
import type { PersonalizeConfigControllerSurface } from './PersonalizeConfigSlot';

import { PersonalizeConfigSlot } from './PersonalizeConfigSlot';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

afterEach(() => {
    standardCleanup();
});

function flattenStyle(style: unknown): Record<string, unknown> {
    return StyleSheet.flatten(style) as Record<string, unknown>;
}

/** The action is the shared button: its look (the primary's gradient, a secondary's edge, a ghost's quiet text) is its `display`. */
function actionDisplay(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string) {
    const buttons = screen.findAllByType(RoundButton).filter((node) => node.props.testID === testID);
    expect(buttons, `the shared button ${testID}`).toHaveLength(1);
    return buttons[0]!.props.display ?? 'default';
}

function actionGroup(node: ReactTestInstance) {
    let parent = node.parent;
    while (parent && String(parent.type) !== 'View') parent = parent.parent;
    return parent;
}

describe('PersonalizeConfigSlot', () => {
    it('fills the phone action rail without putting the primary inside the scrolling body', async () => {
        const onPrimary = vi.fn();
        const screen = await renderScreen(<PersonalizeConfigSlot
            primarySizing="fill"
            controller={{ body: <Text>Long configuration body</Text>, primaryLabel: 'Next', onPrimary,
                onSkip: vi.fn(), showSkip: true }} testID="phone-config"
        />);
        const primary = screen.findHostByTestId('phone-config-primary')!;
        const body = screen.findHostByTestId('phone-config-body')!;
        expect(body.findAll(node => node === primary)).toHaveLength(0);
        await screen.pressByTestIdAsync('phone-config-primary');
        expect(onPrimary).toHaveBeenCalledTimes(1);
    });

    it('leads the phone action rail with a quiet Skip beside a primary that takes the rest (lab pphone-P1)', async () => {
        const onSkip = vi.fn();
        const screen = await renderScreen(<PersonalizeConfigSlot
            primarySizing="fill"
            controller={{ body: <Text>Body</Text>, primaryLabel: 'Next', onPrimary: vi.fn(), onSkip, showSkip: true }}
            testID="phone-config"
        />);
        const skip = screen.findHostByTestId('phone-config-skip')!;
        const primary = screen.findHostByTestId('phone-config-primary')!;
        expect(screen.findByTestId('phone-config-skip-row')).toBeNull();
        // One row: Skip first as quiet text, the primary last (nearest the thumb) across the rest.
        const rail = screen.findHostByTestId('phone-config-actions')!;
        expect(rail.findAll(node => node === skip)).toHaveLength(1);
        expect(rail.findAll(node => node === primary)).toHaveLength(1);
        expect(actionDisplay(screen, 'phone-config-skip')).toBe('ghost');
        expect(actionDisplay(screen, 'phone-config-primary')).toBe('default');
        await screen.pressByTestIdAsync('phone-config-skip');
        expect(onSkip).toHaveBeenCalledTimes(1);
    });

    it('renders and drives a pre-auth onboarding controller surface', async () => {
        const onPrimary = vi.fn();
        const onBack = vi.fn();
        const onSkip = vi.fn();
        const controller = {
            body: <Text>Relay selection body</Text>,
            onPrimary,
            primaryLabel: 'Continue',
            primaryDisabled: false,
            onBack,
            showBack: true,
            onSkip,
            showSkip: true,
            skipLabel: 'Skip setup',
            skipDisabled: false,
            footerHint: <Text>Footer hint</Text>,
        } satisfies Pick<
            OnboardingWizardController,
            | 'body'
            | 'onPrimary'
            | 'primaryLabel'
            | 'primaryDisabled'
            | 'onBack'
            | 'showBack'
            | 'onSkip'
            | 'showSkip'
            | 'skipLabel'
            | 'skipDisabled'
            | 'footerHint'
        >;

        const screen = await renderScreen(
            <PersonalizeConfigSlot controller={controller} testID="personalize-config" />,
        );

        expect(screen.getTextContent()).toContain('Relay selection body');
        expect(screen.getTextContent()).toContain('Footer hint');

        screen.pressByTestId('personalize-config-back');
        screen.pressByTestId('personalize-config-primary');
        screen.pressByTestId('personalize-config-skip');

        expect(onBack).toHaveBeenCalledTimes(1);
        expect(onPrimary).toHaveBeenCalledTimes(1);
        expect(onSkip).toHaveBeenCalledTimes(1);
    });

    // Next is the app's primary button, so it keeps the gradient in both themes (owner ruling 12-06, RS-2); Back is its
    // secondary and Skip the quiet one. The page draws none of them itself.
    it('draws Next, Back and Skip with the shared button displays', async () => {
        const screen = await renderScreen(
            <PersonalizeConfigSlot
                controller={{
                    body: <Text>Configuration body</Text>,
                    onPrimary: vi.fn(),
                    primaryLabel: 'Continue',
                    onBack: vi.fn(),
                    showBack: true,
                    onSkip: vi.fn(),
                    skipLabel: 'Skip setup',
                    showSkip: true,
                }}
                testID="personalize-config"
            />,
        );
        expect(actionDisplay(screen, 'personalize-config-primary')).toBe('default');
        expect(actionDisplay(screen, 'personalize-config-back')).toBe('ghost');
        expect(actionDisplay(screen, 'personalize-config-skip')).toBe('ghost');
        expect(screen.findByTestId('personalize-config-skip-row')).not.toBeNull();
        expect(flattenStyle(screen.findByTestId('personalize-config-skip-row')?.props.style)).toMatchObject({
            alignItems: 'center',
            alignSelf: 'flex-end',
            width: personalizeLayoutTokens.action.trailingRailWidth,
        });
    });

    it('flows the body, footer, and inline skip inside a single scroll (no inner scroller, no floating skip row)', async () => {
        const onSkip = vi.fn();
        const screen = await renderScreen(
            <PersonalizeConfigSlot
                layout="flow"
                controller={{
                    body: <Text>Command card body</Text>,
                    onPrimary: vi.fn(),
                    primaryLabel: 'Continue',
                    onBack: vi.fn(),
                    showBack: true,
                    onSkip,
                    skipLabel: "I'll do this later",
                    showSkip: true,
                    footerHint: <Text>Active Relay pill</Text>,
                }}
                testID="personalize-config"
            />,
        );

        // Body is a plain in-flow View (natural height), not an inner ScrollView
        // that would clip the command card / relay rows (F-W12-3).
        const body = screen.findByTestId('personalize-config-body');
        expect(body).not.toBeNull();
        expect(body?.type).toBe('View');
        expect(flattenStyle(body?.props.style).flex).toBeUndefined();

        // Footer chrome (Active-Relay pill) is in-flow, never overlaid (F-W12-1).
        expect(screen.findByTestId('personalize-config-footer')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Active Relay pill');

        // Skip is an inline quiet secondary inside the action bar — no floating
        // trailing skip row (the ghost affordance owner is killed, F-W12-2).
        expect(screen.findByTestId('personalize-config-skip-row')).toBeNull();
        expect(screen.findByTestId('personalize-config-skip')).not.toBeNull();
        // Back is the secondary companion to Continue; Skip stays on the opposite side.
        const back = screen.findByTestId('personalize-config-back')!;
        expect(actionGroup(back) === actionGroup(screen.findByTestId('personalize-config-primary')!)).toBe(true);
        expect(actionGroup(back) === actionGroup(screen.findByTestId('personalize-config-skip')!)).toBe(false);
        expect(actionDisplay(screen, 'personalize-config-back')).toBe('secondary');
        screen.pressByTestId('personalize-config-skip');
        expect(onSkip).toHaveBeenCalledTimes(1);
    });

    it('renders a setup controller surface with disabled primary and hidden skip', async () => {
        const onPrimary = vi.fn();
        const controller = {
            body: <Text>Machine setup body</Text>,
            onPrimary,
            primaryLabel: 'Continue',
            primaryDisabled: true,
            onBack: undefined,
            backLabel: 'Back',
            showBack: false,
            onSkip: undefined,
            skipLabel: 'Later',
            skipDisabled: undefined,
            showSkip: false,
            footerHint: 'Setup footer',
        } satisfies Pick<
            PersonalizeConfigControllerSurface,
            | 'body'
            | 'onPrimary'
            | 'primaryLabel'
            | 'primaryDisabled'
            | 'onBack'
            | 'backLabel'
            | 'showBack'
            | 'onSkip'
            | 'skipLabel'
            | 'skipDisabled'
            | 'showSkip'
            | 'footerHint'
        >;

        const screen = await renderScreen(
            <PersonalizeConfigSlot controller={controller} testID="personalize-config" />,
        );

        expect(screen.getTextContent()).toContain('Machine setup body');
        expect(screen.getTextContent()).toContain('Setup footer');
        expect(screen.findByTestId('personalize-config-back')).toBeNull();
        expect(screen.findByTestId('personalize-config-skip')).toBeNull();
        expect(screen.findByTestId('personalize-config-primary')?.props.accessibilityState).toMatchObject({
            disabled: true,
        });
    });

    // A step's scroller meets the sheet footer: it fades into it, and into the head, at whichever edge has more to read.
    it('fades the scrolled body into its footer instead of cutting it', async () => {
        const rn = await import('react-native');
        const originalPlatformOs = rn.Platform.OS;
        (rn.Platform as unknown as { OS: string }).OS = 'web';
        vi.resetModules();
        const { PersonalizeConfigSlot: Slot } = await import('./PersonalizeConfigSlot');
        const maskOf = (scrollView: ReactTestInstance): string | undefined => {
            const entries: unknown[] = [scrollView.props.style].flat(Infinity);
            return entries.map((entry) => (entry && typeof entry === 'object' ? (entry as { maskImage?: string }).maskImage : undefined)).find((mask) => mask !== undefined);
        };
        const measure = async (scrollView: ReactTestInstance, offsetY: number) => {
            await act(async () => {
                scrollView.props.onLayout({ nativeEvent: { layout: { width: 358, height: 300 } } });
                scrollView.props.onContentSizeChange(358, 900);
                scrollView.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: offsetY }, layoutMeasurement: { width: 358, height: 300 }, contentSize: { width: 358, height: 900 } } });
            });
        };
        try {
            const screen = await renderScreen(<Slot primarySizing="sheetFooter" controller={{ body: <Text>Tall body</Text>, primaryLabel: 'Next' }} testID="fade-config" />);
            const body = screen.findByType('ScrollView');
            await measure(body, 0);
            const atTop = maskOf(screen.findByType('ScrollView'));
            expect(atTop, 'the footer edge fades while more is below').toBeDefined();
            await measure(body, 600);
            const atEnd = maskOf(screen.findByType('ScrollView'));
            expect(atEnd).toBeDefined();
            expect(atEnd).not.toBe(atTop);
        } finally {
            (rn.Platform as unknown as { OS: string }).OS = originalPlatformOs;
            vi.resetModules();
        }
    });
});
