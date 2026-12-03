export const DESIGN_PLUGIN_ID = 'happier.design';
export const DESIGN_ACTION_IDS = {
    guide: 'guide',
    list: 'work/list', create: 'work/create', read: 'work/read', update: 'work/update', duplicate: 'work/duplicate',
    pages: 'pages/update', frame: 'frame/put', layout: 'layout/update', viewports: 'viewports/update', modes: 'modes/update',
    layers: 'layers/read', find: 'layers/find', edit: 'layers/edit', selection: 'selection/read',
    tokens: 'tokens/read', setTokens: 'tokens/set', code: 'code/read',
    settings: 'settings/read', updateSettings: 'settings/update', restore: 'turn/restore',
    screenshot: 'screenshot', stylesRead: 'styles/read',
    panelStart: 'panel/start', panelSaveVariant: 'panel/save-variant',
    panelJudgeCandidates: 'panel/judge-candidates', panelSummary: 'panel/summary',
    mixApply: 'mix/apply', mixHandoff: 'mix/handoff',
    commentsList: 'comments/list', commentsReply: 'comments/reply', commentsAskAgent: 'comments/ask-agent',
    proposalsCreate: 'proposals/create', proposalsDecide: 'proposals/decide',
    previewPublish: 'preview/publish',
    assetsImport: 'assets/import', assetsAdd: 'assets/add', fontsAdd: 'fonts/add',
    exportCode: 'export/code', exportTokens: 'export/tokens', importFigma: 'import/figma',
    extract: 'sources/extract', systemList: 'system/list', blend: 'system/blend', attach: 'system/attach',
} as const;
