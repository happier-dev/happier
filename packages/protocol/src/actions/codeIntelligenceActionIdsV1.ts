import type { DaemonLspQueryRequest } from '../machines/languageIntelligence.js';

/** Action identity leaf: schema modules and the registry share these constants. */
export const CODE_INTELLIGENCE_ACTION_IDS = ['code.hover.get', 'code.definition.get', 'code.references.list', 'code.symbols.list', 'code.diagnostics.list', 'code.restart',
  'code.rename.preview', 'code.rename.apply', 'code.file.rename.preview', 'code.file.rename.apply', 'code.codeActions.list', 'code.codeAction.apply',
  'code.completion.list', 'code.signature.get', 'code.typeDefinition.get', 'code.implementation.get', 'code.symbols.workspace',
  'code.callHierarchy.get', 'code.format.apply', 'code.imports.organize'] as const;

type CodeIntelligenceActionId = typeof CODE_INTELLIGENCE_ACTION_IDS[number];
type QueryKind = DaemonLspQueryRequest['kind'];

export const CODE_INTELLIGENCE_QUERY_KIND_BY_ACTION_ID = {
  'code.hover.get': 'hover', 'code.definition.get': 'definition', 'code.references.list': 'references',
  'code.symbols.list': 'documentSymbols', 'code.diagnostics.list': 'diagnostics',
  'code.completion.list': 'completion', 'code.signature.get': 'signatureHelp',
  'code.typeDefinition.get': 'typeDefinition', 'code.implementation.get': 'implementation',
  'code.symbols.workspace': 'workspaceSymbol', 'code.callHierarchy.get': 'callHierarchy',
} as const satisfies Readonly<Partial<Record<CodeIntelligenceActionId, QueryKind>>>;

export const CODE_INTELLIGENCE_PREVIEW_KINDS_BY_ACTION_ID = {
  'code.format.apply': ['formatting', 'rangeFormatting'],
  'code.imports.organize': ['organizeImports'],
  'code.rename.preview': ['prepareRename', 'rename'],
  'code.file.rename.preview': ['willRenameFiles'],
  'code.codeActions.list': ['codeActions'],
} as const satisfies Readonly<Partial<Record<CodeIntelligenceActionId, readonly QueryKind[]>>>;

export type CodeIntelligenceQueryActionId = keyof typeof CODE_INTELLIGENCE_QUERY_KIND_BY_ACTION_ID
  | keyof typeof CODE_INTELLIGENCE_PREVIEW_KINDS_BY_ACTION_ID;

export function isCodeIntelligenceQueryKindForAction(actionId: string, kind: unknown): boolean {
  if (typeof kind !== 'string') return false;
  if (Object.hasOwn(CODE_INTELLIGENCE_QUERY_KIND_BY_ACTION_ID, actionId)) {
    return CODE_INTELLIGENCE_QUERY_KIND_BY_ACTION_ID[actionId as keyof typeof CODE_INTELLIGENCE_QUERY_KIND_BY_ACTION_ID] === kind;
  }
  if (Object.hasOwn(CODE_INTELLIGENCE_PREVIEW_KINDS_BY_ACTION_ID, actionId)) {
    const kinds: readonly string[] = CODE_INTELLIGENCE_PREVIEW_KINDS_BY_ACTION_ID[actionId as keyof typeof CODE_INTELLIGENCE_PREVIEW_KINDS_BY_ACTION_ID];
    return kinds.includes(kind);
  }
  return false;
}

export function readCodeIntelligenceWorkspaceEditSource(actionId: string | null) {
  switch (actionId) {
    case 'code.rename.apply':
    case 'code.file.rename.apply':
      return 'files';
    case 'code.codeAction.apply':
      return 'code_action';
    case 'code.format.apply':
    case 'code.imports.organize':
      return 'reviewed_files';
    default:
      return null;
  }
}
