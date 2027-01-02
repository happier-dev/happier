import { definePlugin } from '@happier-dev/plugin-sdk';

import { QA_PLUGIN_ID } from './appMapActionIds.js';
import { appMapActions, appMapCheckoutAccess } from './appMapActions.js';

const translations = ['ca', 'de', 'en', 'es', 'fr', 'it', 'ja', 'pl', 'pt', 'ru', 'zh-Hans', 'zh-Hant']
    .map(locale => ({ locale, resourceId: `i18n-${locale.toLowerCase()}` }));

export const plugin = definePlugin({
    id: QA_PLUGIN_ID,
    version: '0.1.0',
    engines: { happier: '>=0.3.0-0' },
    displayName: { key: 'plugins.qa.title', fallback: 'QA' },
    description: { key: 'plugins.qa.about', fallback: 'Every test of your app in one list, and the ones that need you.' },
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    activation: { events: [] },
    hostAccess: { required: [appMapCheckoutAccess], optional: [] },
    actions: appMapActions,
    resources: Object.fromEntries(translations.map(({ locale, resourceId }) => [resourceId, {
        kind: 'asset' as const, path: `src/i18n/${locale}.json`, contentType: 'application/json',
    }])),
    ui: {
        translations,
        views: [{
            id: 'qa',
            container: 'appPage',
            target: { kind: 'app' },
            renderer: 'qa-native',
            title: { key: 'plugins.qa.title', fallback: 'QA' },
            icon: 'flask',
            placement: { kind: 'rail' },
        }, {
            id: 'qa-project',
            container: 'appPage',
            target: { kind: 'project' },
            renderer: 'qa-native',
            title: { key: 'plugins.qa.title', fallback: 'QA' },
            icon: 'flask',
        }],
        renderers: [{
            id: 'qa-native',
            kind: 'reactNative',
            artifact: 'qa-page',
            requiredHostMethods: ['executeAction', 'openNewSession', 'replacePageLocation'],
        }],
    },
    skills: {
        'qa-test-data': {
            directory: 'skills/qa-test-data',
            description: 'Write a project script that fills the app\'s database with the test data someone describes.',
        },
    },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
export const activate = plugin.activate;
