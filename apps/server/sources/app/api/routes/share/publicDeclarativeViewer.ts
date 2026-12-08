/// <reference lib="dom" />

import { createElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { HappierUiEnvironmentProvider, type HappierUiTheme } from '@happier-dev/plugin-ui/environment';
import { renderInertDeclarativeView, type InertDeclarativeLabels } from '@happier-dev/plugin-ui/declarative';
import { normalizeSessionSurfaceDeclarativeDocumentV1 } from '@happier-dev/protocol/sessions/board';

import { readPublicViewerTheme } from '../../../../../../ui/sources/components/artifacts/publicViewerTheme';

/** The anonymous shell is not localized yet; its labels stay this viewer's English copy. */
const publicViewerLabels: InertDeclarativeLabels = { success: 'Success', warning: 'Warning', error: 'Error', incomplete: 'More in source' };

/** Anonymous content never receives author Actions, Resources, settings or targeted surfaces. */
export function buildPublicSessionDeclarativeView(document: unknown, theme: HappierUiTheme): ReactNode {
    const normalized = normalizeSessionSurfaceDeclarativeDocumentV1({ document, admittedHostActions: [] });
    return renderInertDeclarativeView(normalized.root, theme, publicViewerLabels);
}

/** Mount and dispose one visible public visual through the same portable traversal as the app. */
export function mountPublicSessionDeclarative(root: HTMLElement, document: unknown): () => void {
    const theme = readPublicViewerTheme(root);
    const view = buildPublicSessionDeclarativeView(document, theme);
    const browser = root.ownerDocument.defaultView;
    const renderer = createRoot(root);
    renderer.render(createElement(HappierUiEnvironmentProvider, {
        environment: {
            theme,
            localization: { locale: browser?.navigator.language ?? 'en', direction: root.dir === 'rtl' ? 'rtl' : 'ltr', translate: (_key, fallback) => fallback ?? '' },
            accessibility: { textScale: 1, reducedMotion: true, screenReaderEnabled: false, contrast: 'normal' },
            platform: { platform: 'web', colorScheme: browser?.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' },
            insets: { safeArea: { top: 0, right: 0, bottom: 0, left: 0 } },
        },
        children: view,
    }));
    return () => renderer.unmount();
}
