import { DESIGN_MD_REGISTRY_CONTRIBUTIONS_V1, DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { DESIGN_FRAME_PRESETS } from './artifacts/designFramePresets.js';
import { starterWork } from './artifacts/designWorkCreation.js';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID, DESIGN_PLUGIN_VERSION, designActionName } from './actions/designActionIds.js';
import { DESIGN_REPO_MANIFEST_PATH_PATTERN } from './actions/designRepoContracts.js';
import { designAccountStorageAccess, designActions } from './actions/designActions.js';
import { designBlockActions } from './actions/designBlockActions.js';
import { designBuildActions } from './actions/designBuildActions.js';
import { designCommentActions } from './actions/designCommentActions.js';
import { designPanelStartAction } from './actions/designPanelActions.js';
import { designPanelResultActions } from './actions/designPanelResultActions.js';
import { designPreviewActions } from './actions/designPreviewActions.js';
import { designPreviewSources } from './actions/designPreviewSources.js';
import { designProposalActions, DESIGN_REFINEMENT_ATTACHMENT } from './actions/designProposalActions.js';
import { designRepoActions } from './actions/designRepoActions.js';
import { designMediaActions } from './actions/designMediaActions.js';
import { designBackgroundRemovalActions } from './actions/designBackgroundRemoval.js';
import { designExportActions } from './actions/designExportActions.js';
import { designFigmaImportActions } from './actions/designFigmaImportActions.js';
import { designMixActions, DESIGN_MIX_ATTACHMENT } from './actions/designMixActions.js';
import { DESIGN_MIX_ATTACHMENT_ID, DESIGN_REFINEMENT_ATTACHMENT_ID } from './actions/designAttachmentIds.js';
import { designRequestDataActions } from './actions/designRequestData.js';
import { designRenderActions } from './actions/designRenderDeclarations.js';
import { designCheckoutAccess, designSessionImageAccess, designSourceActions } from './actions/designSourceActions.js';
import { DESIGN_ILLUSTRATIONS_SOURCE } from './registry/illustrationsSource.js';
import { DesignEvidenceV1Schema } from './sources/designEvidenceV1.js';
import { DESIGN_PANEL_IMPROVE_WORKFLOW, DESIGN_PANEL_WORKFLOW } from './workflows/designPanel.js';
import {
    DESIGN_HOME_ARTIFACT, DESIGN_HOME_RENDERER, DESIGN_PAGE_RENDERER, DESIGN_PROJECT_ARTIFACT, DESIGN_PROJECT_RENDERER,
    DESIGN_PROJECT_REPO_FILE_VIEWER_ID, DESIGN_SESSION_REPO_FILE_VIEWER_ID,
    DESIGN_EXPLORE_ARTIFACT, DESIGN_EXPLORE_RENDERER, DESIGN_SETTINGS_ARTIFACT, DESIGN_SETTINGS_RENDERER, designPlacements,
} from './ui/designPage.js';

const evidenceReference = defineProtocolString({ minLength: 1 });
const evidenceCompleteness = DesignEvidenceV1Schema.shape.completeness.enum;
const evidenceExtractionProtocol = defineContributionProtocol({
    id: 'happier.design/evidence-extract',
    version: 1,
    operations: {
        extract: {
            required: true,
            input: { kind: 'protocolDefined', schema: defineProtocolObject({
                sourceRef: evidenceReference,
                projectRef: evidenceReference.optional(),
            }, { policy: 'closed' }) },
            resultSchema: defineProtocolObject({
                evidenceRef: evidenceReference,
                completeness: defineProtocolUnion([
                    defineProtocolLiteral(evidenceCompleteness.complete),
                    defineProtocolLiteral(evidenceCompleteness.partial),
                ]),
            }, { policy: 'closed' }),
            action: { surfaces: ['plugin'], dangerLevel: 'safe' },
        },
    },
});

const { id: illustrationsId, ...illustrationsSource } = DESIGN_ILLUSTRATIONS_SOURCE;

export const plugin = definePlugin({
    resources: {
      'i18n-en': { kind: 'asset', path: 'src/i18n/en.json', contentType: 'application/json' },
      'i18n-de': { kind: 'asset', path: 'src/i18n/de.json', contentType: 'application/json' },
      'i18n-es': { kind: 'asset', path: 'src/i18n/es.json', contentType: 'application/json' },
      'i18n-fr': { kind: 'asset', path: 'src/i18n/fr.json', contentType: 'application/json' },
      'i18n-it': { kind: 'asset', path: 'src/i18n/it.json', contentType: 'application/json' },
      'i18n-pt': { kind: 'asset', path: 'src/i18n/pt.json', contentType: 'application/json' },
      'i18n-ca': { kind: 'asset', path: 'src/i18n/ca.json', contentType: 'application/json' },
      'i18n-ru': { kind: 'asset', path: 'src/i18n/ru.json', contentType: 'application/json' },
      'i18n-pl': { kind: 'asset', path: 'src/i18n/pl.json', contentType: 'application/json' },
      'i18n-ja': { kind: 'asset', path: 'src/i18n/ja.json', contentType: 'application/json' },
      'i18n-zh-hans': { kind: 'asset', path: 'src/i18n/zh-Hans.json', contentType: 'application/json' },
      'i18n-zh-hant': { kind: 'asset', path: 'src/i18n/zh-Hant.json', contentType: 'application/json' },
    },
    id: DESIGN_PLUGIN_ID,
    version: DESIGN_PLUGIN_VERSION,
    displayName: { key: 'plugin.design.name', fallback: 'Design' },
    description: { key: 'plugin.design.description', fallback: 'Create design work and generate React from your design layers.' },
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    activation: { events: [] },
    hostAccess: { required: [designAccountStorageAccess, designCheckoutAccess, designSessionImageAccess], optional: [] },
    contributionPoints: { 'evidence-extract': evidenceExtractionProtocol.point() },
    registrySources: {
        ...DESIGN_MD_REGISTRY_CONTRIBUTIONS_V1,
        [illustrationsId]: illustrationsSource,
    },
    accountCollections: { [designPreviewSources.id]: designPreviewSources },
    actions: {
        ...designActions,
        ...designRepoActions,
        ...designMediaActions,
        ...designBackgroundRemovalActions,
        ...designExportActions,
        ...designFigmaImportActions,
        ...designCommentActions,
        ...designProposalActions,
        ...designPreviewActions,
        ...designSourceActions,
        ...designPanelResultActions,
        ...designMixActions,
        ...designRenderActions,
        ...designBlockActions,
        ...designBuildActions,
        ...designRequestDataActions,
        [DESIGN_ACTION_IDS.panelStart]: designPanelStartAction,
        [DESIGN_ACTION_IDS.guide]: {
            title: { key: 'plugins.design.actions.guide', fallback: 'Read the Design guide' },
            description: 'Ask one Needs You decision question before designing if an open choice about the audience, desired feeling, or trade-off would change the design. Read the guide before you create Design work, for a starter to save, and for branded social or Open Graph presets and capture.',
            surfaces: ['cli', 'mcp', 'agent', 'plugin'],
            // An ordinary Session hears about Design here, only while the plugin is on.
            tool: { name: 'design_guide', promptSnippet: `When the person asks to see a screen design, a mockup or several design directions, first run the Action \`${designActionName(DESIGN_ACTION_IDS.guide)}\` with \`action_execute\` and start a Design panel as it says, instead of describing or sketching them yourself. Requests to write UI code don’t need it.` },
            cli: { path: ['design', 'guide'] },
            dangerLevel: 'safe',
            inputSchema: { type: 'object', additionalProperties: false },
            run: () => ({
                guide: `When someone asks for several directions, options or variants, start a panel with ${designActionName(DESIGN_ACTION_IDS.panelStart)} so the designs appear side by side on the Session’s Board. `
                    + 'Pass brief (what they asked for, in full) and target: for something new {"title":"Bakery app","width":390,"height":844} with their screen size, otherwise the saved frame. '
                    + 'Pass designs when they ask for another number than 3. Leave out runId, and leave out engines unless they name other models. '
                    + 'Don’t ask which look they prefer first: the directions show them different ones. '
                    + 'The panel does the drawing, so don’t create a Design work for it yourself.\n\n'
                    + 'Before creating a Design work or starting a panel, decide whether an open product choice would change the design. '
                    + 'For example, if the layout depends on whom a home page should help first, ask about the audience. Use the Session’s Ask the user Action for one Needs You decision in wait mode. '
                    + 'Offer concrete choices and room for another approach. Wait for the reply, then use it in the brief. Start directly for a clear request or a sent Explore badge. '
                    + 'Use Approaches to try different structures or interactions. Use Styles to vary the visual treatment of the same approach. '
                    + 'When someone picks a design, refine it with a proposal. If none of the designs work and no direction was given, ask what felt wrong or ask for a reference, then try a different idea. '
                    + 'For a sent Explore badge, use the previous round when Panel Start accepts a previous input. Omit the brief, target, system, evidence, engines and judge engine unless the person explicitly changes one. '
                    + 'If wording is the open choice, offer two or three versions in the question. '
                    + 'Start implementation when the person presses Build this or asks to build. Treat preferences and comments as feedback. '
                    + 'Describe relevant details from references in the brief because generators cannot open the attachments. Quote any wording the person wants kept.\n\n'
                    + `Open or create a Design work. To change a design that is already open or saved, don’t create another one: read it with ${designActionName(DESIGN_ACTION_IDS.read)}, then save the change with ${designActionName(DESIGN_ACTION_IDS.edit)}. Send the frame revision with the Artifact revision or repository save basis. `
                    + 'After a conflict, reopen the work. Use the export Actions to get frame code or design tokens. '
                    + 'For branded social and Open Graph visuals, follow the project\'s DESIGN.md. '
                    + `Use the preset's id, name, width and height in work.viewports in ${designActionName(DESIGN_ACTION_IDS.create)} or ${designActionName(DESIGN_ACTION_IDS.viewports)}. `
                    + `Set the frame's viewportId to the preset id in work.frames or in ${designActionName(DESIGN_ACTION_IDS.frame)}. `
                    + `Call ${designActionName(DESIGN_ACTION_IDS.screenshot)} or ${designActionName(DESIGN_ACTION_IDS.lint)} with the Work reference, frame revision, preset viewportId, and selected modeId (default if the work has no modes). `
                    + 'For an Artifact, also supply its saved revision. For repository Work, select the exact Machine with the checkout. '
                    + 'Use a global screenshot invocation to save the PNG as a Happier Artifact.',
                framePresets: DESIGN_FRAME_PRESETS,
                starterWork,
            }),
        },
    },
    workflows: {
        [DESIGN_PANEL_WORKFLOW.id]: { title: DESIGN_PANEL_WORKFLOW.title, definition: DESIGN_PANEL_WORKFLOW.definition },
        [DESIGN_PANEL_IMPROVE_WORKFLOW.id]: { title: DESIGN_PANEL_IMPROVE_WORKFLOW.title, definition: DESIGN_PANEL_IMPROVE_WORKFLOW.definition },
    },
    openableContentViewers: {
        'design-preview': {
            artifactKinds: [DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1],
            browserEntry: './src/render/designPreviewBrowser.ts',
        },
        'design-system': {
            artifactKinds: [DESIGN_SYSTEM_ARTIFACT_KIND_V1],
            browserEntry: './src/render/designSystemBrowser.tsx',
        },
        'project-design-manifest': {
            destination: DESIGN_PROJECT_REPO_FILE_VIEWER_ID,
            contentClasses: ['text'], relativePathPattern: DESIGN_REPO_MANIFEST_PATH_PATTERN,
        },
        'session-design-manifest': {
            destination: DESIGN_SESSION_REPO_FILE_VIEWER_ID,
            contentClasses: ['text'], relativePathPattern: DESIGN_REPO_MANIFEST_PATH_PATTERN,
        },
    },
    composer: { attachments: {
        [DESIGN_MIX_ATTACHMENT_ID]: DESIGN_MIX_ATTACHMENT,
        [DESIGN_REFINEMENT_ATTACHMENT_ID]: DESIGN_REFINEMENT_ATTACHMENT,
    } },
    ui: { translations: [
      { locale: 'en', resourceId: 'i18n-en' },
      { locale: 'de', resourceId: 'i18n-de' },
      { locale: 'es', resourceId: 'i18n-es' },
      { locale: 'fr', resourceId: 'i18n-fr' },
      { locale: 'it', resourceId: 'i18n-it' },
      { locale: 'pt', resourceId: 'i18n-pt' },
      { locale: 'ca', resourceId: 'i18n-ca' },
      { locale: 'ru', resourceId: 'i18n-ru' },
      { locale: 'pl', resourceId: 'i18n-pl' },
      { locale: 'ja', resourceId: 'i18n-ja' },
      { locale: 'zh-Hans', resourceId: 'i18n-zh-hans' },
      { locale: 'zh-Hant', resourceId: 'i18n-zh-hant' },
    ],
        views: designPlacements,
        settingsGroups: [{ id: 'design', title: { key: 'plugins.design.text.design', fallback: 'Design' }, icon: 'settings' }],
        settingsPages: [{ id: 'preferences', title: { key: 'plugins.design.text.design', fallback: 'Design' }, group: { kind: 'plugin', localId: 'design' },
            renderer: DESIGN_SETTINGS_RENDERER, keywords: ['Design', 'breakpoints', 'responsive'] }],
        renderers: [{
            id: DESIGN_PAGE_RENDERER, kind: 'hostedWeb', source: { kind: 'artifact', artifact: DESIGN_PAGE_RENDERER },
            requiredHostMethods: ['context', 'executeAction', 'openSideChat', 'publishCurrentUiContext', 'watchCurrentUiAction', 'readResource', 'watchResource', 'readComposer', 'applyComposer', 'focusComposer', 'deviceState'], mountedRender: true,
        }, {
            id: DESIGN_HOME_RENDERER, kind: 'reactNative', artifact: DESIGN_HOME_ARTIFACT,
            requiredHostMethods: ['executeAction', 'openSurface'],
        }, {
            id: DESIGN_PROJECT_RENDERER, kind: 'reactNative', artifact: DESIGN_PROJECT_ARTIFACT,
            requiredHostMethods: ['executeAction', 'openSurface', 'openResource'],
        }, {
            id: DESIGN_SETTINGS_RENDERER, kind: 'reactNative', artifact: DESIGN_SETTINGS_ARTIFACT,
            requiredHostMethods: ['executeAction'],
        }, {
            id: DESIGN_EXPLORE_RENDERER, kind: 'reactNative', artifact: DESIGN_EXPLORE_ARTIFACT,
            requiredHostMethods: ['readComposer', 'watchComposer', 'applyComposer'],
        }],
    },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
export const { activate, collectionMigrations } = plugin;
export const activateAccount = (api: Parameters<typeof plugin.activateAccount>[0]) =>
    plugin.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activateAccount' });
