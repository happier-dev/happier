import * as React from 'react';
import { act } from 'react-test-renderer';
import { StyleSheet, Text, View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { FindHighlightedText } from '@/components/ui/text/FindHighlightedText';
import { resolvePluginSurfaceStatePresentation } from '@/sync/domains/surfaces/copy';
import { t } from '@/text';

import { PluginSurfaceFailureSummaryContext } from '@/components/plugins/shared/pluginSurfaceStateTitle';
import { PluginSurfacePageHeaderContext } from '@/components/plugins/shared/pluginSurfaceInteractionAvailability';

import { PluginSurfaceFallback, projectPluginSurfaceFallbackFindText } from './PluginSurfaceFallback';

describe('PluginSurfaceFallback', () => {
    it('opens the full failure and its technical details from a Composer region summary', async () => {
        const reasonCode = 'generated_react_native_artifact_missing';
        const subjectName = 'PRs & Issues';
        const title = t('pluginSurfaces.state.namedUnavailable', { name: subjectName });
        const { card } = resolvePluginSurfaceStatePresentation({ state: 'unavailable', reasonCode, subjectName });
        const screen = await renderScreen(
            <PluginSurfaceFailureSummaryContext.Provider value={title}>
                <PluginSurfaceFallback testID="composer-region-failed" reasonCode={reasonCode} subjectName={subjectName} />
            </PluginSurfaceFailureSummaryContext.Provider>,
        );

        expect(screen.getTextContent()).toContain(title);
        expect(screen.getTextContent()).not.toContain(card!.reason);
        const label = screen.findByTestId('composer-region-failed-summary')?.props.accessibilityLabel;
        expect(label).toContain(title);
        expect(label).toContain(card!.reason);
        expect(screen.findByTestId('composer-region-failed-details-toggle')).toBeNull();

        await screen.pressByTestIdAsync('composer-region-failed-summary');
        expect(screen.getTextContent()).toContain(card!.reason);
        expect(screen.getTextContent()).not.toContain(reasonCode);

        await screen.pressByTestIdAsync('composer-region-failed-details-toggle');
        expect(screen.getTextContent()).toContain(reasonCode);
    });

    it('renders admitted declaration wording as the reason while retaining a separate diagnostic', async () => {
        const reason = 'Connect this project to continue.';
        const screen = await renderScreen(<PluginSurfaceFallback testID="page-disabled" reasonCode="policy_disabled" reason={reason} />);
        expect(screen.getTextContent()).toContain(reason);
        expect(projectPluginSurfaceFallbackFindText({ reasonCode: 'policy_disabled', reason }).find(field => field.id === 'structured-unavailable-reason')?.text)
            .toBe(reason);
        expect(screen.getTextContent()).not.toContain('policy_disabled');
    });
    it('decorates the displayed fallback glyphs while retaining human accessibility copy', async () => {
        const reasonCode = 'hosted_web_bridge_timeout';
        const card = resolvePluginSurfaceStatePresentation({ state: 'unavailable', reasonCode }).card!;
        const screen = await renderScreen(
            <PluginSurfaceFallback
                testID="structured-unavailable"
                reasonCode={reasonCode}
                renderText={(field, text) => (
                    <FindHighlightedText
                        text={text}
                        ranges={[{ start: 0, end: text.length, current: field === 'title' }]}
                    />
                )}
            />,
        );

        expect(screen.findByTestId('find-match-current')?.children.join('')).toBe(card.title);
        expect(screen.findByTestId('find-match-all')?.children.join('')).toBe(card.reason);
        expect(screen.getTextContent()).toContain(card.title);
        expect(screen.getTextContent()).toContain(card.reason);
        expect(screen.getTextContent()).not.toContain(reasonCode);
    });

    it('projects exactly the displayed unavailable title and reason, excluding raw diagnostics and skeleton copy', async () => {
        const reasonCode = 'hosted_web_bridge_timeout';
        const screen = await renderScreen(<PluginSurfaceFallback testID="structured-unavailable" reasonCode={reasonCode} />);
        const fields = projectPluginSurfaceFallbackFindText({ reasonCode });

        expect(fields).toEqual([
            { id: 'structured-unavailable-title', text: screen.findByTestId('structured-unavailable-title')?.children.join(''), format: 'plain' },
            { id: 'structured-unavailable-reason', text: screen.findByTestId('structured-unavailable-reason')?.children.join(''), format: 'plain' },
        ]);
        expect(fields.map((field) => field.text).join('\n')).not.toContain(reasonCode);
        expect(projectPluginSurfaceFallbackFindText({ state: 'loading', reasonCode })).toEqual([]);
    });

    it('draws a destination-shaped skeleton while loading, with no alarming copy or action', async () => {
        const onRetry = vi.fn();
        const onManage = vi.fn();
        const screen = await renderScreen(
            <PluginSurfaceFallback
                testID="plugin-surface-unavailable"
                state="loading"
                reasonCode="targeted_contributions_loading"
                action={{ label: t('settingsPlugins.managePlugin'), onPress: onManage }}
                onRetry={onRetry}
            />,
        );

        const skeleton = screen.findByTestId('plugin-surface-unavailable-loading-skeleton');
        expect(skeleton).toBeTruthy();
        expect(skeleton?.props.accessibilityLabel).toBe(t('pluginSurfaces.state.loading.title'));
        expect(screen.findByTestId('plugin-surface-unavailable-action')).toBeNull();
        expect(screen.findByTestId('plugin-surface-unavailable-secondary-action')).toBeNull();
        expect(screen.findByTestId('plugin-surface-unavailable-details-toggle')).toBeNull();
        expect(screen.getTextContent()).not.toContain(t('common.unavailable'));
        expect(screen.getTextContent()).not.toContain(t('settingsPlugins.managePlugin'));
        expect(screen.getTextContent()).not.toContain('targeted_contributions_loading');
        expect(screen.findByTestId(
            'plugin-surface-unavailable-diagnostic-targeted_contributions_loading',
        )).toBeTruthy();
    });

    it('reserves the widget’s body room while its host is still admitting the renderer', async () => {
        const { getWidgetSizeFootprintV1 } = await import('@happier-dev/protocol/widgets');
        const { WidgetFrame } = await import('@/components/widgets/frame/WidgetFrame');
        const footprint = getWidgetSizeFootprintV1('home', 'medium')!;
        const reasonCode = 'plugin_ui_declaration_pending';
        const render = (pending: boolean) => <WidgetFrame
            testID="installed-frame" frameStyle="card" placement="home" title="Installed widget"
            widgetPresentation={{ size: 'medium', footprint }}
            body={{ kind: 'content', children: pending
                ? <PluginSurfaceFallback testID="installed-read" state="loading" reasonCode={reasonCode} />
                : <Text testID="settled-row">Available row</Text> }}
        />;
        const screen = await renderScreen(render(true));
        const room = () => StyleSheet.flatten(screen.findHostByTestId('installed-frame.viewportBody')?.props.style)?.minHeight;
        expect(screen.findByTestId('installed-read-loading-skeleton')?.props.accessibilityLabel).toBe(t('pluginSurfaces.state.loading.title'));
        expect(screen.findByTestId(`installed-read-diagnostic-${reasonCode}`)).not.toBeNull();
        expect(room()).toEqual(expect.any(Number));

        await screen.update(render(false));
        expect(screen.findByTestId('settled-row')).not.toBeNull();
        expect(screen.findByTestId('installed-read-loading-skeleton')).toBeNull();
        expect(room()).toBeUndefined();
    });

    it('keeps a page route\'s identity header above its loading and unavailable states, and only there', async () => {
        const header = <View testID="page-identity-header" />;
        const loading = await renderScreen(
            <PluginSurfacePageHeaderContext.Provider value={{ header, loadingFrame: 'column' }}>
                <PluginSurfaceFallback testID="plugin-surface-unavailable" state="loading" />
            </PluginSurfacePageHeaderContext.Provider>,
        );
        expect(loading.findByTestId('page-identity-header')).toBeTruthy();
        expect(loading.findByTestId('plugin-surface-unavailable-loading-skeleton')).toBeTruthy();

        const unavailable = await renderScreen(
            <PluginSurfacePageHeaderContext.Provider value={{ header, loadingFrame: 'column' }}>
                <PluginSurfaceFallback testID="plugin-surface-unavailable" reasonCode="hosted_web_bridge_timeout" />
            </PluginSurfacePageHeaderContext.Provider>,
        );
        expect(unavailable.findByTestId('page-identity-header')).toBeTruthy();
        expect(unavailable.findByTestId('plugin-surface-unavailable-title')).toBeTruthy();

        const embedded = await renderScreen(<PluginSurfaceFallback testID="plugin-surface-unavailable" state="loading" />);
        expect(embedded.findByTestId('page-identity-header')).toBeNull();
    });

    it('stands a Collection page\'s loading frame in the whole content area, not in the page column', async () => {
        const header = <View testID="page-identity-header" />;
        const widthLimited = async (loadingFrame: 'column' | 'collection') => {
            const screen = await renderScreen(
                <PluginSurfacePageHeaderContext.Provider value={{ header, loadingFrame }}>
                    <PluginSurfaceFallback testID="plugin-surface-unavailable" state="loading" />
                </PluginSurfacePageHeaderContext.Provider>,
            );
            expect(screen.findByTestId('page-identity-header')).toBeTruthy();
            expect(screen.findByTestId('plugin-surface-unavailable-loading-skeleton')).toBeTruthy();
            for (let node = screen.findByTestId('page-identity-header')?.parent ?? null; node !== null; node = node.parent) {
                const style = StyleSheet.flatten(node.props.style) as { maxWidth?: unknown } | undefined;
                if (style?.maxWidth !== undefined) return true;
            }
            return false;
        };
        // A page that heads itself with a page header keeps the reading column; a Collection page under its own
        // toolbar fills the content area the loaded page fills.
        expect(await widthLimited('column')).toBe(true);
        expect(await widthLimited('collection')).toBe(false);
    });

    it('makes Retry the single action for a transient failure and wires it to the host retry', async () => {
        const onRetry = vi.fn();
        const onManage = vi.fn();
        const screen = await renderScreen(
            <PluginSurfaceFallback
                testID="plugin-surface-unavailable"
                reasonCode="targeted_contributions_error"
                action={{ label: t('settingsPlugins.managePlugin'), onPress: onManage }}
                onRetry={onRetry}
            />,
        );

        expect(screen.findByTestId('plugin-surface-unavailable-action')?.props.accessibilityLabel)
            .toBe(t('common.retry'));
        expect(screen.findByTestId('plugin-surface-unavailable-secondary-action')).toBeNull();
        expect(screen.getTextContent()).not.toContain(t('settingsPlugins.managePlugin'));
        await act(async () => {
            screen.pressByTestId('plugin-surface-unavailable-action');
        });
        expect(onRetry).toHaveBeenCalledOnce();
        expect(onManage).not.toHaveBeenCalled();
    });

    it('offers no action for a transient failure when the host has no retry path', async () => {
        const screen = await renderScreen(
            <PluginSurfaceFallback
                testID="plugin-surface-unavailable"
                reasonCode="targeted_contributions_error"
                action={{ label: t('settingsPlugins.managePlugin'), onPress: vi.fn() }}
            />,
        );

        expect(screen.findByTestId('plugin-surface-unavailable-action')).toBeNull();
    });

    it('keeps the raw reason behind a quiet Details disclosure', async () => {
        const screen = await renderScreen(
            <PluginSurfaceFallback
                testID="plugin-surface-unavailable"
                reasonCode="targeted_contributions_error"
            />,
        );

        expect(screen.getTextContent()).not.toContain('targeted_contributions_error');
        await act(async () => {
            screen.pressByTestId('plugin-surface-unavailable-details-toggle');
        });
        expect(screen.findByTestId('plugin-surface-unavailable-details-code')).toBeTruthy();
        expect(screen.getTextContent()).toContain('targeted_contributions_error');
    });

    it('routes a configuration failure to the caller-owned Manage plugin recovery, never Retry', async () => {
        const onPress = vi.fn();
        const onRetry = vi.fn();
        const screen = await renderScreen(
            <PluginSurfaceFallback
                testID="plugin-surface-unavailable"
                reasonCode="required_permission_missing"
                action={{ label: t('settingsPlugins.managePlugin'), onPress }}
                onRetry={onRetry}
            />,
        );

        expect(screen.findByTestId('plugin-surface-unavailable-action')?.props.accessibilityLabel)
            .toBe(t('settingsPlugins.managePlugin'));
        await act(async () => {
            screen.pressByTestId('plugin-surface-unavailable-action');
        });

        expect(onPress).toHaveBeenCalledTimes(1);
        expect(onRetry).not.toHaveBeenCalled();
    });

    it('projects incompatible mounts through the existing route callback with Update semantics', async () => {
        const onPress = vi.fn();
        const screen = await renderScreen(
            <PluginSurfaceFallback
                testID="plugin-surface-unavailable"
                reasonCode="artifact_incompatible"
                action={{ label: t('settingsPlugins.managePlugin'), onPress }}
            />,
        );

        expect(screen.findByTestId('plugin-surface-unavailable-action')?.props.accessibilityLabel).toBe(t('common.update'));
        await act(async () => {
            screen.pressByTestId('plugin-surface-unavailable-action');
        });
        expect(onPress).toHaveBeenCalledOnce();
    });

    it('owns diagnostic-to-copy presentation without exposing the raw host reason', async () => {
        const props = {
            testID: 'plugin-surface-unavailable',
            reasonCode: 'hosted_web_bridge_timeout',
        } as React.ComponentProps<typeof PluginSurfaceFallback> & Readonly<{
            reasonCode: string;
        }>;
        const screen = await renderScreen(<PluginSurfaceFallback {...props} />);

        expect(screen.getTextContent()).toContain(t('pluginRuntime.hostedWebBridgeTimeout'));
        expect(screen.getTextContent()).not.toContain('hosted_web_bridge_timeout');
        expect(screen.findByTestId(
            'plugin-surface-unavailable-diagnostic-hosted_web_bridge_timeout',
        )).toBeTruthy();
    });

    it('preserves the host missing-method cause in the diagnostic disclosure', async () => {
        const screen = await renderScreen(<PluginSurfaceFallback
            testID="plugin-surface-unavailable"
            reasonCode="required_host_methods_unavailable"
            diagnosticDetail="publishCurrentUiContext"
        />);
        await act(async () => screen.findByTestId('plugin-surface-unavailable-details-toggle')?.props.onPress());
        expect(screen.getTextContent()).toContain('publishCurrentUiContext');
    });
});
