import { definePlugin } from '@happier-dev/plugin-sdk';

export const plugin = definePlugin({
    id: 'happier.qa',
    version: '0.1.0',
    engines: { happier: '>=0.3.0-0' },
    displayName: 'QA',
    description: 'Open a QA overview of Workflow tests and suites.',
    ui: {
        views: [{
            id: 'qa',
            container: 'appPage',
            target: { kind: 'app' },
            renderer: 'qa-native',
            title: 'QA',
            placement: { kind: 'rail' },
        }],
        renderers: [{
            id: 'qa-native',
            kind: 'reactNative',
            artifact: 'qa-page',
            requiredHostMethods: ['executeAction'],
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
