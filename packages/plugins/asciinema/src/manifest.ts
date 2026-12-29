import { definePlugin } from '@happier-dev/plugin-sdk';

const castViewer = { extensions: ['.cast'], contentClasses: ['text'], defaultForExtensions: true } as const;
const recordingView = { title: 'Asciinema', icon: 'terminal', container: 'detailsTab', renderer: 'player', instancePolicy: 'singleton' } as const;

const plugin = definePlugin({
    id: 'happier.asciinema',
    version: '0.1.0',
    engines: { happier: '>=0.3.0-0' },
    displayName: 'Asciinema',
    description: 'Play terminal recordings from .cast files.',
    openableContentViewers: {
        cast: { ...castViewer, destination: 'recording' },
        'cast-project': { ...castViewer, destination: 'recording-project' },
    },
    ui: {
        views: [
            { ...recordingView, id: 'recording', target: { kind: 'session' } },
            { ...recordingView, id: 'recording-project', target: { kind: 'project' } },
        ],
        renderers: [{
            id: 'player', kind: 'hostedWeb', source: { kind: 'artifact', artifact: 'player' },
            requiredHostMethods: ['context', 'statOpenableContent', 'readOpenableContent'],
        }],
    },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
export const activate = plugin.activate;
