import type { PluginUiViewV2Input } from '@happier-dev/plugin-sdk/ui';

export const DESIGN_PAGE_ID = 'project-design';
export const DESIGN_HOME_ID = 'design-home';
export const DESIGN_DETAILS_ID = 'session-design';
export const DESIGN_PANEL_CARD_ID = 'panel-card';
export const DESIGN_PAGE_RENDERER = 'design-page';
export const DESIGN_SETTINGS_RENDERER = 'design-settings';

export const designPlacements = [
    { id: DESIGN_PAGE_ID, title: 'Design', description: 'Create and browse design work for this project.',
        container: 'appPage', target: { kind: 'project' }, renderer: DESIGN_PAGE_RENDERER },
    { id: DESIGN_DETAILS_ID, title: 'Design', container: 'detailsTab', target: { kind: 'session' },
        renderer: DESIGN_PAGE_RENDERER, instancePolicy: 'multiple' },
    { id: DESIGN_PANEL_CARD_ID, title: 'Design', container: 'widget', target: { kind: 'session' },
        renderer: DESIGN_PAGE_RENDERER, sizeDeclaration: { sizes: ['medium', 'wide', 'large'], defaultSize: 'large' },
        inputs: { fields: [
            { path: 'session', title: 'Session', widget: 'json', required: true, inputType: { hostType: 'session' } },
            { path: 'panelRunId', title: 'Panel run', widget: 'text' },
        ] },
        inputSchema: { type: 'object', additionalProperties: false, required: ['session'], properties: {
            session: { type: 'object', additionalProperties: false, required: ['serverId', 'sessionId'],
                properties: { serverId: { type: 'string', minLength: 1 }, sessionId: { type: 'string', minLength: 1 } } },
            artifactId: { type: 'string', minLength: 1 }, panelRunId: { type: 'string', minLength: 1 },
        } }, sessionInputPath: 'session' },
    { id: DESIGN_HOME_ID, title: 'Design', icon: 'edit',
        container: 'appPage', target: { kind: 'app' }, renderer: DESIGN_PAGE_RENDERER, placement: { kind: 'rail' },
        // Studio and a frozen preview draw their own Back pill and tool bar: a phone shows them edge to edge.
        phoneImmersiveSubPaths: ['work/{workId}'] },
] satisfies PluginUiViewV2Input[];
