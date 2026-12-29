import type { PluginUiViewV2Input } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_HOME_ID } from '../actions/designActionIds.js';

export { DESIGN_HOME_ID } from '../actions/designActionIds.js';
export const DESIGN_PAGE_ID = 'project-design';
/** The hosted Studio page: the canvas (`work/<id>`), the Soul preview (`system/<id>`) and the flows that end in one. */
export const DESIGN_STUDIO_ID = 'design-studio';
export const DESIGN_DETAILS_ID = 'session-design';
export const DESIGN_PROJECT_REPO_FILE_VIEWER_ID = 'project-design-file';
export const DESIGN_SESSION_REPO_FILE_VIEWER_ID = 'session-design-file';
export const DESIGN_PANEL_CARD_ID = 'panel-card';
/** The Panel card's name on a Board, distinct from the plugin name the widget frame shows beside it. */
export const DESIGN_PANEL_CARD_TITLE = 'Design panel';
/** Hosted web, for the surfaces that draw arbitrary CSS, SVG and the mounted render: Studio, Soul preview, Session. */
export const DESIGN_PAGE_RENDERER = 'design-page';
export const DESIGN_HOME_RENDERER = 'design-home-page';
export const DESIGN_PROJECT_RENDERER = 'project-design-tab';
export const DESIGN_SETTINGS_RENDERER = 'design-settings';
/** The Explore badge's popover in the Session composer. */
export const DESIGN_EXPLORE_RENDERER = 'design-explore';
export const DESIGN_HOME_ARTIFACT = 'design-home-native';
export const DESIGN_PROJECT_ARTIFACT = 'project-design-native';
export const DESIGN_SETTINGS_ARTIFACT = 'design-settings-native';
export const DESIGN_EXPLORE_ARTIFACT = 'design-explore-native';

export const designPlacements = [
    { id: DESIGN_PAGE_ID, title: { key: 'plugins.design.text.design', fallback: 'Design' }, icon: 'edit', description: { key: 'plugins.design.text.theDesignSystemBreakpointsAndDesignWork', fallback: 'The design system, breakpoints and design work for this Project.' },
        container: 'appPage', target: { kind: 'project' }, renderer: DESIGN_PROJECT_RENDERER },
    { id: DESIGN_DETAILS_ID, title: { key: 'plugins.design.text.design', fallback: 'Design' }, container: 'detailsTab', target: { kind: 'session' },
        renderer: DESIGN_PAGE_RENDERER, instancePolicy: 'multiple' },
    { id: DESIGN_PANEL_CARD_ID, title: { key: 'plugins.design.text.designPanel', fallback: DESIGN_PANEL_CARD_TITLE }, container: 'widget', target: { kind: 'session' },
        description: { key: 'plugins.design.panelCard.description', fallback: 'Follow a design panel’s run in the session you choose.' },
        renderer: DESIGN_PAGE_RENDERER, sizeDeclaration: { sizes: ['medium', 'wide', 'large'], defaultSize: 'large' },
        inputs: { fields: [
            { path: 'session', title: 'Session', widget: 'json', required: true, inputType: { hostType: 'session' } },
            { path: 'panelRunId', title: { key: 'plugins.design.text.panelRun', fallback: 'Panel run' }, widget: 'text' },
        ] },
        inputSchema: { type: 'object', additionalProperties: false, required: ['session'], properties: {
            session: { type: 'object', additionalProperties: false, required: ['serverId', 'sessionId'],
                properties: { serverId: { type: 'string', minLength: 1 }, sessionId: { type: 'string', minLength: 1 } } },
            artifactId: { type: 'string', minLength: 1 }, panelRunId: { type: 'string', minLength: 1 },
        } }, sessionInputPath: 'session' },
    { id: DESIGN_HOME_ID, title: { key: 'plugins.design.text.design', fallback: 'Design' }, icon: 'edit', description: { key: 'plugins.design.text.screensAndDesignSystemsYouAndYour', fallback: 'Screens and design systems you and your agents shape together.' },
        container: 'appPage', target: { kind: 'app' }, renderer: DESIGN_HOME_RENDERER, placement: { kind: 'rail' } },
    // Studio draws its own pill header (Back, title, Machine chip), so the host draws no second one.
    { id: DESIGN_STUDIO_ID, title: { key: 'plugins.design.text.designStudio', fallback: 'Design Studio' }, icon: 'edit', headerStyle: 'canvas',
        container: 'appPage', target: { kind: 'app' }, renderer: DESIGN_PAGE_RENDERER },
    { id: DESIGN_PROJECT_REPO_FILE_VIEWER_ID, title: { key: 'plugins.design.text.designStudio', fallback: 'Design Studio' },
        container: 'detailsTab', target: { kind: 'project' }, renderer: DESIGN_PAGE_RENDERER, instancePolicy: 'singleton' },
    { id: DESIGN_SESSION_REPO_FILE_VIEWER_ID, title: { key: 'plugins.design.text.designStudio', fallback: 'Design Studio' },
        container: 'detailsTab', target: { kind: 'session' }, renderer: DESIGN_PAGE_RENDERER, instancePolicy: 'singleton' },
] satisfies PluginUiViewV2Input[];
