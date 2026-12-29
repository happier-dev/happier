import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderSettingsView } from '@/dev/testkit/harness/settingsViewHarness';
import { standardCleanup } from '@/dev/testkit';
import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings, t } from '@/text/i18n';
import { ToolRenderingSettingsView } from './ToolRenderingSettingsView';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null, Octicons: () => null }));

describe('Tool rendering override controls', () => {
    const initialLanguage = getPreferredLanguage();
    afterEach(() => {
        standardCleanup();
        setPreferredLanguageFromSettings(initialLanguage);
    });

    it('updates both tool lists and expanded choices after a synced language change', async () => {
        setPreferredLanguageFromSettings('en');
        const screen = await renderSettingsView(<ToolRenderingSettingsView />);
        const collapsedTitle = () => screen.findAll(node =>
            node.props.itemTrigger?.itemProps?.testID === 'settings-tool-rendering-collapsed-Read')[0]?.props.itemTrigger.title;
        const expanded = () => screen.findAll(node =>
            node.props.testIDPrefix === 'settings-tool-rendering-expanded-Read')[0]?.props;
        const english = { title: collapsedTitle(), full: expanded()?.options[2].label };
        expect(english.title).toBeTruthy();
        expect(expanded()?.title).toBe(english.title);

        await act(async () => {
            await preloadTranslationsForSettings('fr');
            setPreferredLanguageFromSettings('fr');
        });
        expect(getPreferredLanguage()).toBe('fr');

        expect(english.full).not.toBe(t('settingsSession.toolDetailLevel.fullTitle'));
        expect(collapsedTitle()).not.toBe(english.title);
        expect(expanded()?.title).toBe(collapsedTitle());
        expect(expanded()?.options[2].label).toBe(t('settingsSession.toolDetailLevel.fullTitle'));
    });

    it('keeps collapsed SubAgent overrides and offers Full for supported expanded tools', async () => {
        const screen = await renderSettingsView(<ToolRenderingSettingsView />);
        expect(screen.findAll(node =>
            node.props.itemTrigger?.itemProps?.testID === 'settings-tool-rendering-collapsed-SubAgent').length).toBeGreaterThan(0);
        expect(screen.findAll(node => node.props.testIDPrefix === 'settings-tool-rendering-expanded-SubAgent')).toHaveLength(0);
        const read = screen.findAll(node => node.props.testIDPrefix === 'settings-tool-rendering-expanded-Read')[0];
        expect(read?.props.options).toContainEqual({ id: 'full', label: t('settingsSession.toolDetailLevel.fullTitle') });
    });
});
