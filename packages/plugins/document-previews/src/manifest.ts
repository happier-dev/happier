import { definePlugin } from '@happier-dev/plugin-sdk';
import type { PluginUiViewV2Input } from '@happier-dev/plugin-sdk/ui';
import english from './i18n/en.json' with { type: 'json' };
import { DOCUMENT_PREVIEWS_PLUGIN_ID } from './office/officeActionIds.js';
import { officeActions, officeHostAccess } from './office/actions.js';
import { betterOfficeDependencyId, betterOfficeVersion } from './office/betterOffice.js';

const formats = {
    docx: 'plugins.documentPreviews.word',
    xlsx: 'plugins.documentPreviews.workbook',
    pptx: 'plugins.documentPreviews.presentation',
    zip: 'plugins.documentPreviews.archive',
    epub: 'plugins.documentPreviews.epub',
} as const;
const translations = (['ca', 'de', 'en', 'es', 'fr', 'it', 'ja', 'pl', 'pt', 'ru', 'zh-Hans', 'zh-Hant'] as const)
    .map(locale => ({ locale, resourceId: `i18n-${locale.toLowerCase()}` }));
const officeMimeTypes: Readonly<Record<string, string>> = {
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const viewFormats = Object.entries(formats).flatMap(([format, titleKey]) =>
    (['project', 'session', 'app'] as const).flatMap(kind => {
        if (kind === 'app' && !Object.hasOwn(officeMimeTypes, format)) return [];
        const detailsTab = {
            id: `${format}-${kind}-file`,
            title: { key: titleKey, fallback: english[titleKey] },
            icon: 'file',
            renderer: format,
            instancePolicy: 'singleton',
        } as const;
        const view: PluginUiViewV2Input = kind === 'app'
            ? { ...detailsTab, container: 'detailsTab', target: { kind: 'app' } }
            : kind === 'project'
                ? { ...detailsTab, container: 'detailsTab', target: { kind: 'project' } }
                : { ...detailsTab, container: 'detailsTab', target: { kind: 'session' } };
        return [{ format, view, app: kind === 'app' }];
    }));

export const { manifest: PLUGIN_MANIFEST, activate } = definePlugin({
    id: DOCUMENT_PREVIEWS_PLUGIN_ID,
    version: '0.0.0',
    engines: { happier: '>=0.3.0-0' },
    displayName: { key: 'plugin.documentPreviews.name', fallback: 'Document previews' },
    description: { key: 'plugin.documentPreviews.description', fallback: 'Preview Word documents, workbooks, presentations, ZIP archives, and EPUB books in Files.' },
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    hostAccess: { required: officeHostAccess, optional: [] },
    managedDependencies: {
        [betterOfficeDependencyId]: {
            id: betterOfficeDependencyId,
            title: 'BetterOffice CLI',
            executable: 'betteroffice',
            sources: [{ kind: 'managedJavaScriptPackage', installId: 'dep.betteroffice', packageName: '@betteroffice/cli',
                version: betterOfficeVersion, dependencyPins: { '@betteroffice/agents': '0.6.0' } }],
        },
    },
    actions: officeActions,
    resources: Object.fromEntries(translations.map(({ locale, resourceId }) => [resourceId, {
        kind: 'asset' as const, path: `src/i18n/${locale}.json`, contentType: 'application/json',
    }])),
    openableContentViewers: Object.fromEntries(viewFormats.map(({ format, view, app }) => [`${view.id}-viewer`, {
        destination: view.id,
        extensions: ['.' + format],
        ...(app ? { mimeTypes: [officeMimeTypes[format]!] } : {}),
        contentClasses: ['binary'] as const,
        defaultForExtensions: true,
    }])),
    ui: {
        translations,
        views: viewFormats.map(({ view }) => view),
        renderers: Object.keys(formats).map(format => ({
            id: format, kind: 'reactNative' as const, artifact: format,
            requiredHostMethods: ['context', 'statOpenableContent', 'readOpenableContent'],
        })),
    },
});

export const manifest = PLUGIN_MANIFEST;
