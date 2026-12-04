import { DESIGN_MD_REGISTRY_CONTRIBUTIONS_V1 } from '@happier-dev/plugin-sdk/resources';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './actions/designActionIds.js';
import { designAccountStorageAccess, designActions } from './actions/designActions.js';
import { designCommentActions } from './actions/designCommentActions.js';
import { designPanelStartAction } from './actions/designPanelActions.js';
import { designPanelResultActions } from './actions/designPanelResultActions.js';
import { designPreviewActions } from './actions/designPreviewActions.js';
import { designProposalActions } from './actions/designProposalActions.js';
import { designMediaActions } from './actions/designMediaActions.js';
import { designExportActions } from './actions/designExportActions.js';
import { designFigmaImportActions } from './actions/designFigmaImportActions.js';
import { designMixActions, DESIGN_MIX_ATTACHMENT_ID, DESIGN_MIX_ATTACHMENT } from './actions/designMixActions.js';
import { designRenderActions } from './actions/designRenderDeclarations.js';
import { designCheckoutAccess, designSessionImageAccess, designSourceActions } from './actions/designSourceActions.js';
import { DesignEvidenceV1Schema } from './sources/designEvidenceV1.js';
import { DESIGN_PANEL_WORKFLOW } from './workflows/designPanel.js';
import {
    DESIGN_HOME_ARTIFACT, DESIGN_HOME_RENDERER, DESIGN_PAGE_RENDERER, DESIGN_PROJECT_ARTIFACT, DESIGN_PROJECT_RENDERER,
    DESIGN_SETTINGS_ARTIFACT, DESIGN_SETTINGS_RENDERER, designPlacements,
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

export const plugin = definePlugin({
    id: DESIGN_PLUGIN_ID,
    version: '0.0.0',
    displayName: 'Design',
    description: 'Create design work and generate React from your design layers.',
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    activation: { events: [] },
    hostAccess: { required: [designAccountStorageAccess, designCheckoutAccess], optional: [designSessionImageAccess] },
    contributionPoints: { 'evidence-extract': evidenceExtractionProtocol.point() },
    registrySources: DESIGN_MD_REGISTRY_CONTRIBUTIONS_V1,
    actions: {
        ...designActions,
        ...designMediaActions,
        ...designExportActions,
        ...designFigmaImportActions,
        ...designCommentActions,
        ...designProposalActions,
        ...designPreviewActions,
        ...designSourceActions,
        ...designPanelResultActions,
        ...designMixActions,
        ...designRenderActions,
        [DESIGN_ACTION_IDS.panelStart]: designPanelStartAction,
        [DESIGN_ACTION_IDS.guide]: {
            title: 'Read the Design guide',
            surfaces: ['cli', 'mcp', 'agent', 'plugin'],
            cli: { path: ['design', 'guide'] },
            dangerLevel: 'safe',
            inputSchema: { type: 'object', additionalProperties: false },
            run: () => ({ guide: 'Open or create a Design work. Read a frame before editing, then send the Artifact and frame revisions with the layer edits. After a conflict, reopen the work. Use the export Actions to get frame code or design tokens.' }),
        },
    },
    workflows: {
        [DESIGN_PANEL_WORKFLOW.id]: { title: DESIGN_PANEL_WORKFLOW.title, definition: DESIGN_PANEL_WORKFLOW.definition },
    },
    composer: { attachments: { [DESIGN_MIX_ATTACHMENT_ID]: DESIGN_MIX_ATTACHMENT } },
    ui: {
        views: designPlacements,
        settingsGroups: [{ id: 'design', title: 'Design', icon: 'settings' }],
        settingsPages: [{ id: 'preferences', title: 'Design', group: { kind: 'plugin', localId: 'design' },
            renderer: DESIGN_SETTINGS_RENDERER, keywords: ['Design', 'breakpoints', 'responsive'] }],
        renderers: [{
            id: DESIGN_PAGE_RENDERER, kind: 'hostedWeb', source: { kind: 'artifact', artifact: DESIGN_PAGE_RENDERER },
            requiredHostMethods: ['context', 'executeAction'], mountedRender: true,
        }, {
            id: DESIGN_HOME_RENDERER, kind: 'reactNative', artifact: DESIGN_HOME_ARTIFACT,
            requiredHostMethods: ['executeAction', 'openSurface'],
        }, {
            id: DESIGN_PROJECT_RENDERER, kind: 'reactNative', artifact: DESIGN_PROJECT_ARTIFACT,
            requiredHostMethods: ['executeAction', 'openSurface'],
        }, {
            id: DESIGN_SETTINGS_RENDERER, kind: 'reactNative', artifact: DESIGN_SETTINGS_ARTIFACT,
            requiredHostMethods: ['executeAction'],
        }],
    },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
export const activate = plugin.activate;
export const activateAccount = (api: Parameters<typeof plugin.activateAccount>[0]) =>
    plugin.activateAccount(api, { artifactId: 'account-runtime', exportName: 'activateAccount' });
