import { DESIGN_BUILD_ADD_PICTURE_ACTION_REF_V1, DESIGN_BUILD_SAVE_ACTION_REF_V1, DESIGN_REPO_LIST_LOCAL_IDS_V1 } from '@happier-dev/plugin-sdk/actions/design-build-identity';

export const DESIGN_PLUGIN_ID = DESIGN_BUILD_SAVE_ACTION_REF_V1.pluginId;
export const DESIGN_PLUGIN_VERSION = '0.0.0';
export const DESIGN_HOME_ID = 'design-home';
export const DESIGN_PAGE_ID = 'project-design';
export { DESIGN_MIX_ATTACHMENT_ID, DESIGN_AUTOMATIC_BUILD_INTENT, DESIGN_EXPLORE_INTENT } from './designAttachmentIds.js';
export const DESIGN_BLOCK_ACTION_IDS = {
    list: 'system/blocks/list', put: 'system/blocks/put', delete: 'system/blocks/delete',
    insert: 'work/insert-block', refresh: 'work/refresh-block', insertImage: 'work/insert-image',
} as const;
export const DESIGN_ACTION_IDS = {
    guide: 'guide', requestData: 'request-data',
    list: 'work/list', create: 'work/create', read: 'work/read', update: 'work/update', duplicate: 'work/duplicate',
    listRepo: DESIGN_REPO_LIST_LOCAL_IDS_V1.fromProject, copyToRepo: 'work/copy-to-repo', copyToAccount: 'work/copy-to-account',
    repoRead: 'repo/read', repoSave: 'repo/save', repoCreate: 'repo/create', repoList: DESIGN_REPO_LIST_LOCAL_IDS_V1.onCheckout,
    templateApply: 'template/apply',
    storeAdopt: 'store/adopt',
    pages: 'pages/update', frame: 'frame/put', layout: 'layout/update', viewports: 'viewports/update', modes: 'modes/update',
    layers: 'layers/read', find: 'layers/find', edit: 'layers/edit', selection: 'selection/read',
    tokens: 'tokens/read', setTokens: 'tokens/set', code: 'code/read',
    settings: 'settings/read', updateSettings: 'settings/update', restore: 'turn/restore',
    screenshot: 'screenshot', stylesRead: 'styles/read', lint: 'lint',
    panelStart: 'panel/start', panelSaveVariant: 'panel/save-variant',
    panelJudgeCandidates: 'panel/judge-candidates', panelSummary: 'panel/summary',
    mixApply: 'mix/apply', mixHandoff: 'mix/handoff',
    commentsList: 'comments/list', commentsReply: 'comments/reply', commentsAskAgent: 'comments/ask-agent',
    proposalsCreate: 'proposals/create', proposalsDecide: 'proposals/decide',
    builtPrepareRepo: 'built/prepare-repo',
    builtAddPicture: DESIGN_BUILD_ADD_PICTURE_ACTION_REF_V1.localId,
    builtSave: DESIGN_BUILD_SAVE_ACTION_REF_V1.localId, builtList: 'built/list', builtRead: 'built/read', builtAccept: 'built/accept', builtDelete: 'built/delete',
    previewPublish: 'preview/publish', previewList: 'preview/list', previewFreeze: 'preview/freeze',
    assetsImport: 'assets/import', assetsAdd: 'assets/add', assetsRemoveBackground: 'assets/remove-background', fontsAdd: 'fonts/add',
    assetsImportRepoFolder: 'assets/import-repo-folder',
    exportCode: 'export/code', exportTokens: 'export/tokens', importFigma: 'import/figma',
    extract: 'sources/extract', extractCheckout: 'sources/extract-checkout',
    systemList: 'system/list', blend: 'system/blend', attach: 'system/attach',
    blockList: DESIGN_BLOCK_ACTION_IDS.list, blockPut: DESIGN_BLOCK_ACTION_IDS.put, blockDelete: DESIGN_BLOCK_ACTION_IDS.delete,
    blockInsert: DESIGN_BLOCK_ACTION_IDS.insert, blockRefresh: DESIGN_BLOCK_ACTION_IDS.refresh,
    libraryImageInsert: DESIGN_BLOCK_ACTION_IDS.insertImage,
} as const;

/** The full id an Agent runs an Action by. Text written for an Agent names Actions this way. */
export function designActionName(id: string) {
    return `${DESIGN_PLUGIN_ID}/actions/${id}`;
}

/** Follow-up on the admitted revision so a person or agent can request rendered findings. */
export function designCheckHint<T>(input: T) {
    return { action: DESIGN_ACTION_IDS.lint, input } as const;
}

/** The Actions the daemon's own browser carries out. A host asks this before it loads the renderer. */
export type DesignRenderActionId = (typeof DESIGN_ACTION_IDS)['screenshot' | 'stylesRead' | 'lint'];

export function isDesignRenderAction(localId: string): localId is DesignRenderActionId {
    return localId === DESIGN_ACTION_IDS.screenshot || localId === DESIGN_ACTION_IDS.stylesRead || localId === DESIGN_ACTION_IDS.lint;
}
