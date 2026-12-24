import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { MemoryActionInputSchemasV1 as inputs, MemoryActionOutputSchemasV1 as outputs } from '../../prompts/library/memoryActionsV1.js';
import type { ActionSpecProjectionMetadata, PreNormalizedActionSpec } from '../actionSpecs.js';
import type { z } from '../../zodRuntimePolicy.js';
import { actionInputServerId } from './definition.js';

function memoryInputServerId(input: z.output<(typeof inputs)[keyof typeof inputs]>) {
  return 'ref' in input ? input.ref.serverId
    : 'sessionRef' in input && input.sessionRef ? input.sessionRef.serverId
      : 'scope' in input ? input.scope === 'project' ? input.projectRef.serverId : undefined
        : 'serverId' in input ? input.serverId : undefined;
}

const common = {
  placements: [], executionPlacement: 'account', requiredAuthority: 'account_automation',
  inputHints: { fields: [] },
  surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
} as const;
type MemoryDocumentActionSpec = {
  [Id in keyof typeof inputs]: ActionSpecProjectionMetadata & typeof common & Readonly<{
    id: Id;
    approval: Id extends 'memory.read' | 'memory.list'
      ? { result: 'none' }
      : { result: 'optional'; flow: 'deferred' };
    inputSchema: (typeof inputs)[Id];
    outputSchema: (typeof outputs)[Id];
  }>;
}[keyof typeof inputs];
export const MEMORY_DOCUMENT_ACTION_SPECS_V1: readonly MemoryDocumentActionSpec[] = lazyActionSpecArray(() => [
  // The writes answer `changesAccount: false` because only their target tells: the memory owner refuses Account memory.
  { ...common, id: 'memory.decision.save', approval: { result: 'optional', flow: 'deferred' }, title: 'Save a decision', safety: 'danger', sideEffectClass: 'write', changesAccount: false,
    description: 'Save a decision with an explicit reason and exact committed source-message reference through the same memory target, duplicate review, full-revision CAS and lazy attachment owner as remember. The server admits source read and disclosure to the destination Artifact before writing. Human approval is host-derived; agent or waived saves record no human approval. Expiry is Never or a date. Missing source support returns an explicit unavailable or unsupported failure.',
    inputHints: { ...common.inputHints, description: 'Save a decision with its reason and a link to the conversation that supports it.', },
    bindings: { mcpToolName: 'memory_decision_save', voiceClientToolName: 'memoryDecisionSave' },
    cli: { acceptsServerId: true, commands: [{ path: ['memory', 'decision', 'save'], visibility: 'canonical' }] },
    inputSchema: inputs['memory.decision.save'], outputSchema: outputs['memory.decision.save'],
    invocationServerIdForInput: actionInputServerId(inputs['memory.decision.save'], memoryInputServerId) },
  { ...common, id: 'memory.remember', approval: {result: 'optional',flow: 'deferred'}, title: 'Remember a fact', safety: 'danger', sideEffectClass: 'write', changesAccount: false,
    description: 'Remember sanitized text in the index or an optional topic. Related active facts return memory_duplicate_choice_required before writing or requesting approval. Resubmit the exact reviewed target and revision with an explicit duplicateChoice: update or replace the selected fact with archived history, or keep_both. With only text, it is saved in the memory of the calling Session. Otherwise target a reviewed document, a Session, or an explicit Account or qualified Project scope. A missing scope document is created and attached lazily. A Bot defaults to its own memory; an ordinary Session uses Project memory when present, else Account memory. Private writes are allowed; shared writes ask first and retain the reviewed document and revision without rebasing.',
    inputHints: { ...common.inputHints, description: 'Save a fact to memory. If similar facts already exist, choose how to keep or combine them.', },
    bindings: { mcpToolName: 'memory_remember', voiceClientToolName: 'memoryRemember' },
    cli: { acceptsServerId: true, commands: [{ path: ['memory', 'remember'], visibility: 'canonical' }] },
    inputSchema: inputs['memory.remember'], outputSchema: outputs['memory.remember'],
    invocationServerIdForInput: actionInputServerId(inputs['memory.remember'], memoryInputServerId) },
  { ...common, id: 'memory.update', approval: {result: 'optional',flow: 'deferred'}, title: 'Update a remembered fact', safety: 'danger', sideEffectClass: 'write', changesAccount: false,
    description: 'Correct a fact at the reviewed Artifact revision and move its replacement to the optional destination topic (omitted means index). Other related active facts require explicit duplicateChoice at that same revision. Preserve the previous fact in archive with host-derived provenance. Unchanged-wording renewal preserves approval; changed decision wording retains its source and reason but clears prior approval unless the host witnesses a new approval. With topic archive and restore true, restore into restoreTopic (omitted means index), retaining the original id and source when keeping both. Related active facts require the same explicit duplicate choice; update or replace archives the selected active fact. Refuse if a replacement still references the archived source. Conflicts return the current version without rebasing.',
    inputHints: { ...common.inputHints, description: 'Correct a saved fact or restore one from the archive. Earlier wording stays in history.', },
    bindings: { mcpToolName: 'memory_update', voiceClientToolName: 'memoryUpdate' },
    cli: { acceptsServerId: true, commands: [{ path: ['memory', 'update'], visibility: 'canonical' }] },
    inputSchema: inputs['memory.update'], outputSchema: outputs['memory.update'],
    invocationServerIdForInput: actionInputServerId(inputs['memory.update'], memoryInputServerId) },
  { ...common, id: 'memory.forget', approval: {result: 'optional',flow: 'deferred'}, title: 'Forget a remembered fact', safety: 'danger', sideEffectClass: 'write', changesAccount: false,
    description: 'Move a fact from the selected topic (omitted means index) into archive at the reviewed Artifact revision, without erasing searchable history. Conflicts return the current version.',
    inputHints: { ...common.inputHints, description: 'Move a saved fact to the archive and keep it available in history.', },
    bindings: { mcpToolName: 'memory_forget', voiceClientToolName: 'memoryForget' },
    cli: { acceptsServerId: true, commands: [{ path: ['memory', 'forget'], visibility: 'canonical' }] },
    inputSchema: inputs['memory.forget'], outputSchema: outputs['memory.forget'],
    invocationServerIdForInput: actionInputServerId(inputs['memory.forget'], memoryInputServerId) },
  { ...common, id: 'memory.read', returnsContent: 'none', approval: {result: 'none'}, title: 'Read memory', safety: 'safe', sideEffectClass: 'read',
    description: 'Read the current memory index with topic titles and summaries, or only the named section when topic is supplied. The archive topic includes expired and previously replaced or forgotten facts. Return the observed header/body revision.',
    inputHints: { ...common.inputHints, description: 'Read the memory index or open a single topic.', },
    bindings: { mcpToolName: 'memory_read', voiceClientToolName: 'memoryRead' },
    cli: { acceptsServerId: true, commands: [{ path: ['memory', 'read'], visibility: 'canonical' }] },
    inputSchema: inputs['memory.read'], outputSchema: outputs['memory.read'],
    invocationServerIdForInput: actionInputServerId(inputs['memory.read'], memoryInputServerId) },
  { ...common, id: 'memory.list', returnsContent: 'none', approval: {result: 'none'}, title: 'List memory documents', safety: 'safe', sideEffectClass: 'read',
    description: 'Read one page from the Account Artifact inventory, preserving its coverage and continuation cursor.',
    inputHints: { ...common.inputHints, description: 'See the memory documents available to your account.', },
    bindings: { mcpToolName: 'memory_list', voiceClientToolName: 'memoryList' },
    cli: { acceptsServerId: true, commands: [{ path: ['memory', 'list'], visibility: 'canonical' }] },
    inputSchema: inputs['memory.list'], outputSchema: outputs['memory.list'],
    invocationServerIdForInput: actionInputServerId(inputs['memory.list'], memoryInputServerId) },
] as const satisfies readonly PreNormalizedActionSpec[]);
