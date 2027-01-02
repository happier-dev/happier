import { lazyActionSpecArray } from '../../lazyActionSpecValue.js';

import { WORK_BOARD_ACTION_IDS_V1, type WorkBoardActionIdV1 } from '../../../boards/actionIdsV1.js';
import { WorkBoardActionInputSchemasV1, WorkBoardActionOutputSchemasV1 } from '../../../boards/actionsV1.js';
import { SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1, SESSION_BOARD_ACTION_OUTPUT_SCHEMAS_V1, SESSION_BOARD_MUTATION_SERVER_TRANSPORT_V1 } from '../../../sessions/board/actions.js';
import { SESSION_BOARD_GET_CLI_PROJECTION, SESSION_BOARD_ITEM_REMOVE_CLI_PROJECTION, SESSION_BOARD_ITEM_UPSERT_CLI_PROJECTION, SESSION_BOARD_LAYOUT_UPDATE_CLI_PROJECTION, SESSION_VISUAL_DESTINATION_HINT } from '../sessionBoardCli.js';
import { SESSION_BOARD_ACTION_MCP_TOOL_NAMES_V1 } from '../../../sessions/board/actionIds.js';
import { describeSessionVisualApprovalSummary } from '../definition.js';
import { describeWidgetActionApprovalSummary } from '../widgets.js';
import { phrase } from '../approvalPhrase.js';
import { projectSessionAllowedBoardOutcome } from './sessionBoardHistory.js';
import { BoardItemRefV1Schema, WorkBoardWidgetIntentV1Schema, type WorkBoardIntentV1 } from '../../../boards/workBoardV1.js';
import { widgetPageChangeNeedsReviewV1 } from '../../../widgets/widgetPageChangeV1.js';
import type { ActionSpecProjectionMetadata, ApprovalPresentationContext, PreNormalizedActionSpec } from '../definition.js';
import type { ApprovalActionReference } from '../../actionApprovalPresentation.js';

export const WORK_BOARD_ACTION_TITLES: Readonly<Record<WorkBoardActionIdV1, string>> = {
  'boards.list': 'List Boards',
  'boards.apply': 'Edit Board',
};

const deletesBoard = (input: unknown): boolean => {
  const parsed = WorkBoardActionInputSchemasV1['boards.apply'].safeParse(input);
  return !parsed.success || parsed.data.intent.kind === 'delete';
};

function workBoardIntentNeedsReview(input: unknown): boolean {
  const parsed = WorkBoardActionInputSchemasV1['boards.apply'].safeParse(input);
  if (!parsed.success) return true;
  // Delete removes the Artifact and widget network access widens what a guest can reach.
  return parsed.data.intent.kind === 'delete' || parsed.data.intent.kind === 'widget_network';
}

/** What one Board edit does. A widget edit reads as its own Action does; the Board itself is named beside it. */
function describeWorkBoardIntent(intent: WorkBoardIntentV1, context?: ApprovalPresentationContext): string | null {
  const widget = (action: Parameters<typeof describeWidgetActionApprovalSummary>[0], change: object = intent) =>
    describeWidgetActionApprovalSummary(action, change, context);
  switch (intent.kind) {
    case 'create': return phrase(context, 'Create the Board “{name}”.', { name: intent.board.name });
    case 'delete': return phrase(context, 'Delete this Board.');
    case 'update': return intent.patch.name !== undefined && Object.keys(intent.patch).length === 1
      ? phrase(context, 'Rename this Board to “{name}”.', { name: intent.patch.name }) : phrase(context, 'Change this Board’s settings.');
    case 'add_items': return phrase(context, 'Add items to this Board.');
    case 'remove_item': return phrase(context, 'Remove an item from this Board.');
    case 'set_positions': return phrase(context, 'Move items on this Board.');
    case 'board_inputs': return phrase(context, 'Change the settings this Board’s widgets share.');
    case 'board_inputs_reset': return phrase(context, 'Reset the settings this Board’s widgets share.');
    case 'widget_add': return widget('widgets.item.add', { surface: intent.ref.surface, instance: intent.instance });
    case 'widget_remove': return widget('widgets.item.remove', { ref: intent.ref, instance: intent.expectedInstance });
    case 'widget_move': return phrase(context, 'Move a widget on this Board.');
    case 'widget_size': return widget('widgets.item.size.set');
    case 'widget_frame': return widget('widgets.item.frame.set');
    case 'widget_rename': return widget('widgets.item.rename');
    case 'widget_inputs': return widget('widgets.item.inputs.set');
    case 'widget_inputs_reset': return widget('widgets.item.inputs.reset');
    case 'widget_network': return widget('widgets.item.network.set');
  }
}

/** One item on a Board, by what it is. */
function readBoardItemReference(value: unknown): ApprovalActionReference | undefined {
  const item = BoardItemRefV1Schema.safeParse(value);
  if (!item.success) return undefined;
  const { serverId, id } = item.data.qualifiedId;
  switch (item.data.kind) {
    case 'session': return { kind: 'session', id, serverId };
    case 'machine': return { kind: 'machine', id, serverId };
    case 'workflow': return { kind: 'workflow', id };
    case 'workflow_run': return { kind: 'workflowRun', id };
    case 'task': return { kind: 'boardTask', id, serverId };
  }
}

export const WORK_BOARD_ACTION_SPECS_V1: readonly PreNormalizedActionSpec[] = lazyActionSpecArray(() => WORK_BOARD_ACTION_IDS_V1.map((id): PreNormalizedActionSpec => ({
  id, approval: { result: 'required' },
  ...(id === 'boards.apply' ? {
    approvalPresentation: {
      summary: (input, context) => {
        const change = WorkBoardActionInputSchemasV1['boards.apply'].safeParse(input).data?.intent;
        return change ? describeWorkBoardIntent(change, context) : null;
      },
      // `boardId` repeats the intent's own. The sentence says the kind of edit; places and routing identify nothing for a person.
      technicalInputPaths: ['boardId', 'intent.kind', 'intent.board.id',
        ...WorkBoardWidgetIntentV1Schema._zod.def.options.flatMap(option => [...option.shape.kind.def.values].map(equals => ({ path: 'intent.ref', when: { path: 'intent.kind', equals } }))),
        'intent.positionsByItemRef', 'intent.membership', 'intent.expectedPresentation', 'intent.instance.id', 'intent.instance.definition.kind', 'expectedPages'],
      clearInputPaths: ['intent.patch.source.sections', 'intent.patch.source.filter'],
      inputHints: { fields: [
        { path: 'boardId', title: 'Board', widget: 'text' },
        { path: 'intent', title: 'Change', widget: 'json', required: true },
        { path: 'intent.boardId', title: 'Board', widget: 'text' },
        { path: 'intent.refs', title: 'Items', widget: 'json' },
        { path: 'intent.ref', title: 'Item', widget: 'json' },
        { path: 'intent.patch', title: 'Settings', widget: 'json' },
        { path: 'expectedPages', title: 'Reviewed pages', widget: 'json' },
      ] },
      referenceForField: (path, value) => path === 'intent.ref' || path === 'intent.refs.[]' || path === 'intent.patch.source.picked.[]'
        ? readBoardItemReference(value)
        : typeof value !== 'string' ? undefined
        : path === 'intent.boardId' || path === 'intent.instance.definition.artifactId'
          ? { kind: 'artifact', id: value, unavailableWithoutName: true }
        : path === 'intent.instance.definition.id' ? { kind: 'builtinWidget', id: value } : undefined,
    },
    safetyForInput: (input: unknown) => deletesBoard(input) || widgetPageChangeNeedsReviewV1('boards.apply', input) ? 'danger' as const : 'safe' as const,
    approvalPolicy: {
      uiConfirmation: 'direct' as const,
      uiConfirmationForInput: workBoardIntentNeedsReview,
    },
  } : {}),
  title: WORK_BOARD_ACTION_TITLES[id],
  description: id === 'boards.list'
    ? 'List this Home Account’s saved Boards, including their names, item references and layout. This reads Home Boards; session.board.get reads a Session’s own Board.'
    : 'Replay a Board intent through its canonical Artifact. Supports create, delete, update, add_items, remove_item, set_positions, board_inputs to set Board-wide widget bindings, and board_inputs_reset to reset them; agent moves do not prune positions.',
  // An aggregate intent can delete a Board, so mutation approval uses the shared danger policy.
  safety: id === 'boards.list' ? 'safe' : 'danger',
  returnsContent: 'none',
  sideEffectClass: id === 'boards.list' ? 'read' : 'danger', changesAccount: id !== 'boards.list',
  executionPlacement: 'account', requiredAuthority: 'account_automation',
  placements: [],
  bindings: { mcpToolName: id.replaceAll('.', '_'), voiceClientToolName: id.replaceAll('.', '_'), rpcMethod: id },
  surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: true },
  toolExposure: { agent: 'discoverable_only', mcp: 'discoverable_only' },
  inputSchema: WorkBoardActionInputSchemasV1[id],
  outputSchema: WorkBoardActionOutputSchemasV1[id],
  inputHints: { title: WORK_BOARD_ACTION_TITLES[id],
    description: id === 'boards.list'
      ? 'Execute with action_execute {"actionId":"boards.list","input":{}}. This discoverable Action does not need a dedicated boards_list tool.'
      : 'Create, edit or remove a Board, or change its items, layout and shared widget inputs.',
    fields: id === 'boards.list' ? [] : [
    { path: 'boardId', title: 'Board id', widget: 'text', description: 'Optional; must match the intent target when supplied.' },
    { path: 'intent', title: 'Board intent', widget: 'json', required: true,
      description: 'Use kind create, delete, update, add_items, remove_item, set_positions, board_inputs {boardId, bindings, paths?} to set Board-wide widget bindings, or board_inputs_reset {boardId, paths?} to reset them. References include kind and qualifiedId {serverId, id}.' },
  ] },
  cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] },
})));

type SessionBoardActionSpec = {
  [Id in keyof typeof SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1]: ActionSpecProjectionMetadata & Readonly<{
    id: Id;
    approval: Id extends 'session.board.get'
      ? Readonly<{ result: 'required' }>
      : Readonly<{ result: 'optional'; flow: 'deferred' }>;
    inputSchema: (typeof SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1)[Id];
    outputSchema: (typeof SESSION_BOARD_ACTION_OUTPUT_SCHEMAS_V1)[Id];
  }>;
}[keyof typeof SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1];

export const SESSION_BOARD_ACTION_SPECS: readonly SessionBoardActionSpec[] = lazyActionSpecArray(() => Object.freeze([
  {
    id: 'session.board.get', returnsContent: 'none', executionPlacement: 'session', approval: {result: 'required'},
    title: 'Read Session visuals',
    description: 'Read shared Session visuals and Board placement: item identities, exact revisions, and current Session capabilities. Exact itemIds return full item content.',
    safety: 'safe',
    sideEffectClass: 'read',
    placements: [],
    bindings: { voiceClientToolName: 'session_board_get', mcpToolName: SESSION_BOARD_ACTION_MCP_TOOL_NAMES_V1['session.board.get'] },
    examples: {
      mcp: { argsExample: '{"sessionId":"{{sessionId}}","itemIds":["release-checklist"],"limit":100}' },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'See visuals and layout for the current Session Board.',
      title: 'Read Board',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text' },
        { path: 'itemIds', title: 'Exact item ids', widget: 'text_list', listSeparator: 'comma' },
        { path: 'cursor', title: 'Page cursor', widget: 'text' },
        { path: 'limit', title: 'Page size', widget: 'integer' },
      ],
    },
    outputSchema: SESSION_BOARD_ACTION_OUTPUT_SCHEMAS_V1['session.board.get'],
    inputSchema: SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1['session.board.get'],
    cli: SESSION_BOARD_GET_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    // The Board is Home's record; nothing runs on the Session's Machine.
    id: 'session.board.item.upsert', executionPlacement: 'session', agentMachineReach: 'outside', originalExecution: { nativePurpose: 'session_board_write' }, approvalPolicy: {
      uiConfirmation: 'direct',
    }, approval: {result: 'optional',flow: 'deferred'},
    title: 'Show or update a Session visual',
    approvalPresentation: { summary: describeSessionVisualApprovalSummary },
    description: 'Show or update one Session visual at a stable id: declarative charts/tables, hostedHtml bundles, or live widgets. A chart takes y for one number per x, or series and value for several. For Daily usage, use item.source.kind="widget" with instance.definition={kind:"builtin",id:"usage_daily"}; bind session to this Session id (null for Account usage), period to {relative:"today"}, and metric to "tokens" or "cost". Live usage reads through the viewer\'s ordinary usage.query Resource admission; no separate Resource tool is needed. Supply item content, or copySource with the exact same-Home source Session, item and revision to create an independent copy in another Session. Same-Session Pin uses layout.update. New visuals default to transcript; board and both use the Board\'s first view unless placement names another. expectedItemRevision is the exact optimistic-concurrency operand.',
    safety: 'safe',
    sideEffectClass: 'write', changesAccount: false,
    placements: [],
    bindings: { voiceClientToolName: 'session_board_item_upsert', mcpToolName: SESSION_BOARD_ACTION_MCP_TOOL_NAMES_V1['session.board.item.upsert'] },
    serverTransport: SESSION_BOARD_MUTATION_SERVER_TRANSPORT_V1,
    examples: {
      mcp: {
        argsExample: '{"sessionId":"{{sessionId}}","itemId":"orders","expectedItemRevision":null,"destination":"transcript","item":{"v":1,"title":"Orders by day","frame":"frameless","height":{"mode":"auto","fallback":"regular"},"source":{"kind":"declarative","document":{"version":1,"root":{"kind":"chart","label":"Orders by day","style":"bar","data":{"kind":"value","value":[{"day":"Mon","orders":12},{"day":"Tue","orders":15}]},"rows":[],"x":{"path":["day"],"type":"string"},"y":{"path":["orders"],"type":"number"}}}}}}',
      },
      sdk: {
        codeExample: `const document = ${JSON.stringify({ version: 1, root: {
          kind: 'countedGroups', label: 'Questions by topic', rows: [],
          data: { kind: 'value', value: [
            { topic: 'Billing', questions: 32, sample: 'Where are my invoices?', status: 'known' },
            { topic: 'Shipping', questions: 8, sample: 'Do we ship on Fridays?', status: 'needsYou' },
          ] },
          name: { path: ['topic'], type: 'string' }, count: { path: ['questions'], type: 'number' },
          example: { path: ['sample'], type: 'string' }, state: { path: ['status'], type: 'string' },
        } }, null, 2)};`,
      },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'Add or update a visual on the Session Board.',
      title: 'Show a Session visual',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text' },
        { path: 'itemId', title: 'Item id', widget: 'text', required: true },
        { path: 'expectedItemRevision', title: 'Expected item revision', widget: 'text', required: true },
        SESSION_VISUAL_DESTINATION_HINT,
        { path: 'item', title: 'Item (or copy source)', widget: 'json' },
        { path: 'copySource', title: 'Exact other-Session visual to copy', widget: 'json' },
        { path: 'placement', title: 'Placement', widget: 'json' },
      ],
    },
    outputSchema: SESSION_BOARD_ACTION_OUTPUT_SCHEMAS_V1['session.board.item.upsert'],
    sessionAllowedOutcome: projectSessionAllowedBoardOutcome,
    inputSchema: SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1['session.board.item.upsert'],
    cli: SESSION_BOARD_ITEM_UPSERT_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.board.item.remove', executionPlacement: 'session', agentMachineReach: 'outside', approval: {result: 'optional',flow: 'deferred'},
    irreversible: true,
    title: 'Remove a Session visual',
    description: 'Remove one Session visual. Include expectedLayoutRevision to atomically remove its Board placements. All Session readers lose the visual; installed plugins are unaffected.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: false,
    placements: [],
    bindings: { voiceClientToolName: 'session_board_item_remove', mcpToolName: SESSION_BOARD_ACTION_MCP_TOOL_NAMES_V1['session.board.item.remove'] },
    serverTransport: SESSION_BOARD_MUTATION_SERVER_TRANSPORT_V1,
    examples: {
      mcp: {
        argsExample: '{"sessionId":"{{sessionId}}","itemId":"release-checklist","expectedItemRevision":"ssr1.AAAACHN5c3JlY18xAAAAAQ","expectedLayoutRevision":"ssr1.AAAACHN5c3JlY18xAAAAAQ"}',
      },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'Remove the selected visual from the Session Board.',
      title: 'Remove a Board item',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text' },
        { path: 'itemId', title: 'Item id', widget: 'text', required: true },
        { path: 'expectedItemRevision', title: 'Expected item revision', widget: 'text', required: true },
        { path: 'expectedLayoutRevision', title: 'Expected layout revision', widget: 'text' },
      ],
    },
    outputSchema: SESSION_BOARD_ACTION_OUTPUT_SCHEMAS_V1['session.board.item.remove'],
    sessionAllowedOutcome: projectSessionAllowedBoardOutcome,
    inputSchema: SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1['session.board.item.remove'],
    cli: SESSION_BOARD_ITEM_REMOVE_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'session.board.layout.update', executionPlacement: 'session', agentMachineReach: 'outside', approvalPolicy: { uiConfirmation: 'direct' }, approval: {result: 'optional',flow: 'deferred'},
    title: 'Organize the Session Board',
    description: 'Apply exactly one semantic Board organization change: create, rename, move or remove a view, or place, move, unpin, resize or set a shared frame style on an item placement. Frame styles are card or plain; null clears the override. Moves use stable sibling anchors, never indices.',
    safety: 'safe',
    sideEffectClass: 'write', changesAccount: false,
    placements: [],
    bindings: { voiceClientToolName: 'session_board_layout_update', mcpToolName: SESSION_BOARD_ACTION_MCP_TOOL_NAMES_V1['session.board.layout.update'] },
    serverTransport: SESSION_BOARD_MUTATION_SERVER_TRANSPORT_V1,
    examples: {
      mcp: {
        argsExample: '{"sessionId":"{{sessionId}}","expectedLayoutRevision":"ssr1.AAAACHN5c3JlY18xAAAAAQ","operation":{"op":"item.move","itemId":"release-checklist","fromTabId":"overview","toTabId":"metrics","anchor":{"side":"before","itemId":"burndown"}}}',
      },
    },
    surfaces: {
      ui: true,
      voice: true,
      agent: true,
      mcp: true,
      cli: true,
      rpc: false,
    },
    inputHints: {
      description: 'Rearrange the visuals on the Session Board.',
      title: 'Organize the Board',
      fields: [
        { path: 'sessionId', title: 'Session id', prompt: 'Which session?', widget: 'text' },
        { path: 'expectedLayoutRevision', title: 'Expected layout revision', widget: 'text', required: true },
        { path: 'operation', title: 'Layout operation', widget: 'json', required: true },
      ],
    },
    outputSchema: SESSION_BOARD_ACTION_OUTPUT_SCHEMAS_V1['session.board.layout.update'],
    sessionAllowedOutcome: projectSessionAllowedBoardOutcome,
    inputSchema: SESSION_BOARD_ACTION_INPUT_SCHEMAS_V1['session.board.layout.update'],
    cli: SESSION_BOARD_LAYOUT_UPDATE_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
] as const));
