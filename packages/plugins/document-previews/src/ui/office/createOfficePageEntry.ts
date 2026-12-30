import { createElement, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { applyPluginUiThemeCssVariables, createPluginUiRenderContext } from '@happier-dev/plugin-sdk/ui/client';
import type { RenderContext, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface, useSurfaceContext } from '@happier-dev/plugin-ui';

import english from '../../i18n/en.json' with { type: 'json' };
import { readOfficeFile, watchOfficeFile, type HostedOfficeFormat } from '../../office/page/readOfficeFile.js';
import type { CreateOfficeAdapter } from '../../office/viewer/adapter.js';
import { useDocumentPreviewCopy } from '../copy.js';
import { OfficePage } from './OfficePage.js';
import './office.css';
import './typing.css';

function OfficeUnavailable({ message }: { message: 'chooseFile' | 'unavailable' }) {
    const copy = useDocumentPreviewCopy();
    return createElement('p', { role: message === 'chooseFile' ? 'status' : 'alert' }, copy(message));
}

function applyPageTheme(surface: SurfaceContext) {
    const element = document.documentElement;
    applyPluginUiThemeCssVariables(surface.theme, element);
    element.style.colorScheme = surface.colorScheme;
    element.classList.toggle('dark', surface.colorScheme === 'dark');
    element.lang = surface.locale;
    element.dir = surface.direction;
}

function installOfficeRandomUUID() {
    const { crypto } = globalThis;
    if (typeof crypto.randomUUID === 'function') return;

    Object.defineProperty(crypto, 'randomUUID', {
        configurable: true,
        writable: true,
        value(): ReturnType<Crypto['randomUUID']> {
            const bytes = crypto.getRandomValues(new Uint8Array(16));
            bytes[6] = (bytes[6]! & 0x0f) | 0x40;
            bytes[8] = (bytes[8]! & 0x3f) | 0x80;
            const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
            return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
        },
    });
}

export function createOfficePageEntry(format: HostedOfficeFormat, loadAdapter: () => Promise<CreateOfficeAdapter>) {
    const renderOffice = defineUiSurface(function OfficeMount(context: RenderContext) {
        const surface = useSurfaceContext();
        const [bound] = useState(() => {
            const file = readOfficeFile(context);
            return file?.format === format ? { file, watchFile: watchOfficeFile(context, file) } : { file };
        });
        const { file, watchFile } = bound;
        useLayoutEffect(() => applyPageTheme(surface), [surface]);
        return file?.format === format
            ? createElement(OfficePage, {
                context: { ...context, surface },
                file,
                loadAdapter,
                watchFile,
            })
            : createElement(OfficeUnavailable, { message: file ? 'unavailable' : 'chooseFile' });
    });

    return async function openOffice() {
        const container = document.getElementById('office');
        if (!container) return;
        try {
            installOfficeRandomUUID();
            const context = await createPluginUiRenderContext();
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
