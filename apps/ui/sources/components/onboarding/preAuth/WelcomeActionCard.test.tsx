import * as React from 'react';
import { act } from 'react-test-renderer';
import { StyleSheet } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { motionTokens } from '@/components/ui/motion/motionTokens';

// Load the real UI owner graph before the interaction deadline begins.
await import('./WelcomeActionCard');

describe('WelcomeActionCard', () => {
    it('constrains the Home address pill to its column while keeping the full address accessible', async () => {
        const { WelcomeActionCard } = await import('./WelcomeActionCard');
        const address = 'https://long-hostname.example.test:8443';
        const screen = await renderScreen(<WelcomeActionCard
            testID="home-pill" presentation="pill" title={address} trailingIconName="caret-right" onPress={() => {}}
        />);
        const hit = screen.findByTestId('home-pill');
        expect(hit?.props.accessibilityLabel).toBe(address);
        expect(StyleSheet.flatten(hit?.props.style)).toMatchObject({ maxWidth: '100%' });
        expect(StyleSheet.flatten(screen.findByTestId('home-pill-text')?.props.style)).toMatchObject({
            minWidth: 0, flexShrink: 1, alignItems: 'stretch',
        });
    });

    it('exposes its decision and description accessibly and invokes it once', async () => {
        const onPress = vi.fn();
        const { WelcomeActionCard } = await import('./WelcomeActionCard');
        const screen = await renderScreen(
            <WelcomeActionCard
                testID="welcome-action"
                title="Continue"
                subtitle="Use this Home"
                onPress={onPress}
            />,
        );

        expect(screen.findByTestId('welcome-action')?.props).toMatchObject({
            accessibilityRole: 'button',
            accessibilityLabel: 'Continue',
            accessibilityHint: 'Use this Home',
            nativeID: 'welcome-action',
        });
        expect(screen.findByTestId('welcome-action-subtitle')?.props.nativeID).toBeUndefined();
        await screen.pressByTestIdAsync('welcome-action');
        expect(onPress).toHaveBeenCalledOnce();
    });

    it('moves the whole card with the shared tactile press and settles on release', async () => {
        const { WelcomeActionCard } = await import('./WelcomeActionCard');
        const flatten = (style: unknown): Record<string, unknown> => (Array.isArray(style)
            ? style.reduce((acc: Record<string, unknown>, next) => ({ ...acc, ...(flatten(next)) }), {})
            : ((style as Record<string, unknown> | null | undefined) ?? {}));
        // A fresh element per frame: the Reanimated test stub resolves animated
        // styles on render, and the memoized card skips identical props.
        const scene = () => <WelcomeActionCard testID="welcome-action" title="Continue" onPress={() => {}} />;
        const screen = await renderScreen(scene());
        const card = () => {
            const frames = screen.findByTestId('welcome-action')!.findAll((node) => String(node.type) === 'Animated.View');
            return flatten(frames[0]!.props.style);
        };

        await act(async () => {
            screen.findByTestId('welcome-action')!.props.onPressIn();
        });
        await screen.update(scene());
        expect(card()).toMatchObject({ borderRadius: 14, transform: [{ scale: motionTokens.press.scale }] });

        await act(async () => {
            screen.findByTestId('welcome-action')!.props.onPressOut();
        });
        await screen.update(scene());
        expect(card()).toMatchObject({ transform: [{ scale: 1 }] });
    });

    it('answers the press at once: a door whose work has begun stays pressed until it says what it is doing', async () => {
        const { WelcomeActionCard } = await import('./WelcomeActionCard');
        const { WelcomeActionAdmissionContext } = await import('./WelcomeActionList');
        const flatten = (style: unknown): Record<string, unknown> => (Array.isArray(style)
            ? style.reduce((acc: Record<string, unknown>, next) => ({ ...acc, ...(flatten(next)) }), {})
            : ((style as Record<string, unknown> | null | undefined) ?? {}));
        const scene = (pendingActionId: string | null) => (
            <WelcomeActionAdmissionContext.Provider value={{ pendingActionId, run: async (_id, action) => { await action(); } }}>
                <WelcomeActionCard testID="welcome-primary-start" primary presentation="button" title="First time here"
                    pendingTitle="Making your key…" onPress={() => {}} />
            </WelcomeActionAdmissionContext.Provider>
        );
        const screen = await renderScreen(scene(null));
        const card = () => flatten(screen.findByTestId('welcome-primary-start')!
            .findAll((node) => String(node.type) === 'Animated.View')[0]!.props.style);

        await act(async () => {
            screen.findByTestId('welcome-primary-start')!.props.onPressIn();
            screen.findByTestId('welcome-primary-start')!.props.onPressOut();
        });
        await screen.update(scene('welcome-primary-start'));
        // The Reanimated stub resolves animated styles on render: one more frame shows what the press left.
        await screen.update(scene('welcome-primary-start'));
        expect(screen.findByTestId('welcome-primary-start-title')?.props.children).toBe('First time here');
        expect(card()).toMatchObject({ transform: [{ scale: motionTokens.press.scale }] });

        await screen.update(scene(null));
        await screen.update(scene(null));
        expect(card()).toMatchObject({ transform: [{ scale: 1 }] });
    });

    it('keeps an unavailable card explaining itself with its accessory as the only control', async () => {
        const onPress = vi.fn();
        const onRetry = vi.fn();
        const { WelcomeActionCard } = await import('./WelcomeActionCard');
        const screen = await renderScreen(
            <WelcomeActionCard
                testID="service"
                title="Continue with Acme"
                subtitle="Acme is unavailable right now."
                iconName="sign-in"
                unavailable={{ accessory: <WelcomeActionCard testID="service-retry" title="Retry" onPress={onRetry} escape /> }}
                onPress={onPress}
            />,
        );

        // Not a button: a disabled card nested around a live Retry would be one control announcing two.
        const cardNodes = screen.findAll((node) => node.props.testID === 'service');
        expect(cardNodes.length).toBeGreaterThan(0);
        expect(cardNodes.some((node) => node.props.accessibilityRole === 'button')).toBe(false);
        expect(screen.findByTestId('service-subtitle')?.props.children).toBe('Acme is unavailable right now.');
        await screen.pressByTestIdAsync('service-retry');
        expect(onRetry).toHaveBeenCalledOnce();
        expect(onPress).not.toHaveBeenCalled();
    });

    it("renders a provider's Home-projected connect colour behind its mark and ignores a value that is not a colour", async () => {
        // teams-lane-03/01 §10.2: a client renders the Home's projected
        // connect-button colour and never discards it for a dynamic provider.
        const { WelcomeActionCard } = await import('./WelcomeActionCard');
        const flatten = (style: unknown): Record<string, unknown> => (Array.isArray(style)
            ? style.reduce((acc: Record<string, unknown>, next) => ({ ...acc, ...(flatten(next)) }), {})
            : ((style as Record<string, unknown> | null | undefined) ?? {}));
        const screen = await renderScreen(
            <>
                <WelcomeActionCard testID="provider" title="Continue with Company login" iconName="sign-in"
                    accentColor="#0B5FFF" onPress={() => {}} />
                <WelcomeActionCard testID="malformed" title="Continue with Other" iconName="sign-in"
                    accentColor="url(javascript:alert(1))" onPress={() => {}} />
            </>,
        );

        expect(flatten(screen.findByTestId('provider-accent')?.props.style)).toMatchObject({ backgroundColor: '#0B5FFF' });
        expect(screen.findByTestId('malformed-accent')).toBeFalsy();
        expect(screen.findByTestId('malformed-icon')).toBeTruthy();
    });
    it('draws a quiet way with the plain glyph every quiet way uses, even when its provider projects a colour', async () => {
        // LABPARITY-ACCEPT-B-1118 (10): the colour is a door's; a filled tile among the outline rows reads as noise.
        const { WelcomeActionCard } = await import('./WelcomeActionCard');
        const screen = await renderScreen(
            <>
                <WelcomeActionCard testID="quiet-provider" presentation="row" title="Continue with GitHub" iconName="sign-in"
                    accentColor="#24292F" onPress={() => {}} />
                <WelcomeActionCard testID="quiet-email" presentation="row" title="Email and password" iconName="envelope"
                    onPress={() => {}} />
            </>,
        );

        expect(screen.findByTestId('quiet-provider-accent')).toBeFalsy();
        expect(screen.findByTestId('quiet-provider-icon')?.props.color).toBe(screen.findByTestId('quiet-email-icon')?.props.color);
    });
});
