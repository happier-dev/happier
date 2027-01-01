import { definePlugin } from '@happier-dev/plugin-sdk';
import { POWERPOINT_PRESENTATION_MIME } from './office/officeActionContract.js';
import type { PluginUiViewV2Input } from '@happier-dev/plugin-sdk/ui';
import english from './i18n/en.json' with { type: 'json' };
import { DOCUMENT_PREVIEWS_PLUGIN_ID } from './office/officeActionIds.js';
import { officeActions, officeHostAccess } from './office/actions.js';
import { betterOfficeAgentsVersion, betterOfficeDependencyId, betterOfficeVersion, betterOfficeWordReaderId } from './office/betterOffice.js';
import { OFFICE_SELECTION_ATTACHMENT_LOCAL_ID, OFFICE_SELECTION_RENDERER_ID, officeSelectionAttachment } from './office/composer/officeSelectionAttachment.js';
import { OFFICE_SELECTION_DRAG_SOURCE_ID, OfficeSelectionDragReferenceSchema } from './office/composer/officeSelectionDragSource.js';
import { isHostedOfficeFormat, officeFileExtensions } from './office/page/readOfficeFile.js';

const formats = {
    docx: 'plugins.documentPreviews.word',
    xlsx: 'plugins.documentPreviews.workbook',
    pptx: 'plugins.documentPreviews.presentation',
    zip: 'plugins.documentPreviews.archive',
    epub: 'plugins.documentPreviews.epub',
} as const;
const translations = (['ca', 'de', 'en', 'es', 'fr', 'it', 'ja', 'pl', 'pt', 'ru', 'zh-Hans', 'zh-Hant'] as const)
    .map(locale => ({ locale, resourceId: `i18n-${locale.toLowerCase()}` }));
const officeMimeTypes: Readonly<Record<string, readonly string[]>> = {
    docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel.sheet.macroEnabled.12'],
    pptx: [POWERPOINT_PRESENTATION_MIME],
};
const officeHostMethods = ['context', 'watchContext', 'statOpenableContent', 'readOpenableContent', 'watchOpenableContent',
    'executeAction', 'activeComposer', 'readComposer', 'applyComposer', 'focusComposer', 'writeClipboard', 'updateEntityDragDrop',
    'deviceState'] as const;
const viewFormats = Object.entries(formats).flatMap(([format, titleKey]) =>
    (['project', 'session', 'app'] as const).flatMap(kind => {
        if (kind === 'app' && !Object.hasOwn(officeMimeTypes, format)) return [];
        const hostedRenderer = format === 'pptx' ? kind === 'app' ? 'office-pptx-kept' : 'office-pptx'
            : format === 'docx' && kind === 'app' ? 'office-kept-word'
            : format === 'xlsx' && kind === 'app' ? 'office-xlsx-kept'
            : format === 'docx' || format === 'xlsx' ? `office-${format}` : undefined;
        const detailsTab = {
            id: `${format}-${kind}-file`,
            title: { key: titleKey, fallback: english[titleKey] },
            icon: 'file',
            renderer: hostedRenderer ?? format,
            ...(hostedRenderer ? { fallbackRenderers: [format] } : {}),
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
                version: betterOfficeVersion, dependencyPins: { '@betteroffice/agents': betterOfficeAgentsVersion } }],
        },
        [betterOfficeWordReaderId]: {
            id: betterOfficeWordReaderId,
            title: 'BetterOffice Word reader',
            executable: 'betteroffice-mcp',
            sources: [{ kind: 'managedJavaScriptPackage', installId: 'dep.betteroffice-word-reader',
                packageName: '@betteroffice/agents', version: betterOfficeAgentsVersion }],
        },
    },
    actions: officeActions,
    composer: { attachments: { [OFFICE_SELECTION_ATTACHMENT_LOCAL_ID]: officeSelectionAttachment } },
    dragSources: {
        [OFFICE_SELECTION_DRAG_SOURCE_ID]: {
            title: { key: 'office.selection', fallback: 'Office selection' },
            composerAttachment: OFFICE_SELECTION_ATTACHMENT_LOCAL_ID,
            referenceSchema: OfficeSelectionDragReferenceSchema.jsonSchema,
            client: { artifactId: 'office-selection', exportName: 'activate' },
            platforms: ['web', 'ios', 'android'],
        },
    },
    resources: Object.fromEntries(translations.map(({ locale, resourceId }) => [resourceId, {
        kind: 'asset' as const, path: `src/i18n/${locale}.json`, contentType: 'application/json',
    }])),
    openableContentViewers: Object.fromEntries(viewFormats.map(({ format, view, app }) => [`${view.id}-viewer`, {
        destination: view.id,
        extensions: isHostedOfficeFormat(format) ? [...officeFileExtensions[format]] : ['.' + format],
        ...(app ? { mimeTypes: [...officeMimeTypes[format]!] } : {}),
        contentClasses: ['binary'] as const,
        defaultForExtensions: true,
    }])),
    ui: {
        translations,
        views: viewFormats.map(({ view }) => view),
        renderers: [...Object.keys(formats).map(format => ({
            id: format, kind: 'reactNative' as const, artifact: format,
            requiredHostMethods: ['context', 'statOpenableContent', 'readOpenableContent'],
        })), {
            id: OFFICE_SELECTION_RENDERER_ID, kind: 'reactNative', artifact: 'office-selection',
        }, ...(['xlsx', 'docx'] as const).map(format => ({
            id: `office-${format}`, kind: 'hostedWeb' as const,
            source: { kind: 'artifact' as const, artifact: `office-${format}` }, mountedRender: true,
            requiredHostMethods: officeHostMethods,
        })), {
            id: 'office-kept-word', kind: 'hostedWeb', source: { kind: 'artifact', artifact: 'office-docx' }, mountedRender: true,
            requiredHostMethods: [...officeHostMethods.filter(method => method !== 'watchOpenableContent'),
                'selectActionInput', 'attachOpenableContentToSession'],
        }, {
            id: 'office-pptx', kind: 'hostedWeb',
            source: { kind: 'artifact', artifact: 'office-pptx' }, mountedRender: true,
            requiredHostMethods: [...officeHostMethods, 'pickWorkspaceFile'],
        }, ...(['pptx', 'xlsx'] as const).map(format => ({
            id: `office-${format}-kept`, kind: 'hostedWeb' as const,
            source: { kind: 'artifact' as const, artifact: `office-${format}` }, mountedRender: true,
            requiredHostMethods: officeHostMethods.filter(method => method !== 'watchOpenableContent'),
        }))],
    },
});

export const manifest = PLUGIN_MANIFEST;
