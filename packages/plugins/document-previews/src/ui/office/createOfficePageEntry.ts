import { createElement, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { applyPluginUiThemeCssVariables, createPluginUiRenderContext } from '@happier-dev/plugin-sdk/ui/client';
import { OpenableContentRefV1Schema, type RenderContext, type SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface, LoadingState, useSurfaceContext } from '@happier-dev/plugin-ui';

import english from '../../i18n/en.json' with { type: 'json' };
import { readOfficeFile, watchOfficeFile, type HostedOfficeFormat } from '../../office/page/readOfficeFile.js';
import type { TrackedCopy } from '../../office/trackedCopy.js';
import type { CreateOfficeAdapter } from '../../office/viewer/adapter.js';
import { useDocumentPreviewCopy } from '../copy.js';
import { OfficePage } from './OfficePage.js';
import './office.css';
import './typing.css';

function OfficeUnavailable({ message }: { message: 'chooseFile' | 'unavailable' }) {
    const copy = useDocumentPreviewCopy();
    return createElement('p', { role: message === 'chooseFile' ? 'status' : 'alert' }, copy(message));
}

/** Files names a file before its Project's address is known, and opens this page again with the address. */
function OfficeOnItsWay() {
    const copy = useDocumentPreviewCopy();
    return createElement(LoadingState, { title: copy('reading'), testID: 'document-preview-loading' });
}

function applyPageTheme(surface: SurfaceContext) {
    const element = document.documentElement;
    applyPluginUiThemeCssVariables(surface.theme, element);
    element.style.colorScheme = surface.colorScheme;
    element.classList.toggle('dark', surface.colorScheme === 'dark');
    element.lang = surface.locale;
    element.dir = surface.direction;
}

export function createOfficePageEntry(format: HostedOfficeFormat, loadAdapter: () => Promise<CreateOfficeAdapter>, makeTrackedCopy?: TrackedCopy) {
    const renderOffice = defineUiSurface(function OfficeMount(context: RenderContext) {
        const surface = useSurfaceContext();
        const [bound] = useState(() => {
            const file = readOfficeFile(context, format);
            return file?.format === format ? { file, watchFile: watchOfficeFile(context, file) } : { file };
        });
        const { file, watchFile } = bound;
        useLayoutEffect(() => applyPageTheme(surface), [surface]);
        return file?.format === format
            ? createElement(OfficePage, {
                context: { ...context, surface },
                file,
                loadAdapter,
                makeTrackedCopy,
                watchFile,
            })
            : OpenableContentRefV1Schema.safeParse(context.launchInput).data?.kind === 'workspaceFile' ? createElement(OfficeOnItsWay)
            : createElement(OfficeUnavailable, { message: file ? 'unavailable' : 'chooseFile' });
    });

    return async function openOffice() {
        const container = document.getElementById('office');
        if (!container) return;
        try {
            const context = await createPluginUiRenderContext({ preferFileHead: true });
            if (context.signal.aborted) return;
            applyPageTheme(context.surface);
            const root = createRoot(container);
            context.signal.addEventListener('abort', () => root.unmount(), { once: true });
            root.render(renderOffice(context));
        } catch {
            container.setAttribute('role', 'alert');
            container.textContent = english['plugins.documentPreviews.unavailable'];
        }
    };
}
