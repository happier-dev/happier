import type { WorkflowDocumentYamlLocationV1 } from './workflowDocumentSchemasV1.js';
import { readWorkflowLocatorOperandPathV1, readWorkflowLocatorV1 } from './workflowLocatorRepairV1.js';
import { walkWorkflowBlocks, workflowChildLists, workflowDefinitionInvocationBlocksV1,
  type WorkflowBlock, type WorkflowDefinitionV1 } from './workflowV1.js';

/** The packaged CLI's split chunk of this CommonJS package has only `default`. */
async function loadYaml() {
  const yaml = await import('yaml');
  return { ...yaml.default, ...yaml };
}

export async function readYamlDocument(yaml: string): Promise<
  Readonly<{ ok: true; value: unknown }> | Readonly<{ ok: false; yamlLocation?: WorkflowDocumentYamlLocationV1 }>
> {
  const { LineCounter, parseDocument } = await loadYaml();
  try {
    const lineCounter = new LineCounter();
    const parsed = parseDocument(yaml, { strict: true, uniqueKeys: true, merge: false, lineCounter, prettyErrors: false });
    const diagnostic = parsed.errors[0] ?? parsed.warnings[0];
    if (diagnostic) {
      const { line, col: column } = lineCounter.linePos(diagnostic.pos[0]);
      return { ok: false,
        ...(line > 0 ? { yamlLocation: { line, column } } : {}) };
    }
    return { ok: true, value: parsed.toJS({ maxAliasCount: 0 }) };
  } catch {
    return { ok: false };
  }
}

export async function serializeWorkflowYaml(value: unknown): Promise<string> {
  const { stringify } = await loadYaml();
  return stringify(value, { aliasDuplicateObjects: false });
}

export async function appendWorkflowYamlFields(yaml: string, fields: Readonly<Record<string, unknown>>): Promise<string> {
  const { parseDocument } = await loadYaml();
  const document = parseDocument(yaml, { strict: true, uniqueKeys: true, merge: false });
  for (const [key, value] of Object.entries(fields)) document.set(key, value);
  return document.toString();
}

/** Splice parsed value ranges so the writer can keep the author's surrounding bytes. */
export async function editWorkflowYamlLocatorsV1(yaml: string, current: WorkflowDefinitionV1,
  updated: WorkflowDefinitionV1, leafIds: readonly string[]): Promise<string | null> {
  const edits = new Set(leafIds);
  const replacements = new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(updated)).flatMap(leaf => {
    if (leaf.kind !== 'action' || !edits.has(leaf.id)) return [];
    const locator = readWorkflowLocatorV1(leaf);
    return locator === null ? [] : [[leaf.id, JSON.stringify(locator)] as const];
  }));
  if (replacements.size !== edits.size) return null;
  const spans = await findWorkflowYamlLocatorRanges(yaml, current, replacements.keys());
  if (!spans) return null;
  let output = yaml;
  for (const { id, start, end } of spans.sort((a, b) => b.start - a.start)) {
    output = output.slice(0, start) + replacements.get(id)! + output.slice(end);
  }
  return output;
}

/** Read the exact authored locator token, or restore it in a copy used to check the earlier file digest. */
export async function readWorkflowYamlLocatorTokenV1(yaml: string, definition: WorkflowDefinitionV1, leafId: string,
  previousToken?: string): Promise<string | null> {
  const [range] = await findWorkflowYamlLocatorRanges(yaml, definition, [leafId]) ?? [];
  if (!range) return null;
  const { start, end } = range;
  return previousToken === undefined ? yaml.slice(start, end) : yaml.slice(0, start) + previousToken + yaml.slice(end);
}

async function findWorkflowYamlLocatorRanges(yaml: string, current: WorkflowDefinitionV1, leafIds: Iterable<string>) {
  const { isNode, parseDocument } = await loadYaml();
  const parsed = parseDocument(yaml, { strict: true, uniqueKeys: true, merge: false });
  if (parsed.errors.length || parsed.warnings.length) return null;

  const pendingIds = new Set(leafIds);
  const count = pendingIds.size;
  type Path = (string | number)[];
  const pending: { block: WorkflowBlock; path: Path }[] = [];
  for (const key of ['blocks', 'onRunFailure', 'alwaysAtEnd'] as const) {
    current[key]?.forEach((block, index) => pending.push({ block, path: ['definition', key, index] }));
  }
  const spans: { id: string; start: number; end: number }[] = [];
  while (pending.length && pendingIds.size) {
    const { block, path } = pending.pop()!;
    for (const children of workflowChildLists(block)) {
      children.blocks.forEach((child, index) => pending.push({ block: child, path: [...path, ...children.path, index] }));
    }
    if (block.kind === 'loop' && block.repetition.kind === 'evaluate') {
      pending.push({ block: block.repetition.evaluator, path: [...path, 'repetition', 'evaluator'] });
    }
    if (block.kind !== 'action' || !pendingIds.delete(block.id)) continue;
    const operand = readWorkflowLocatorOperandPathV1(block.input.payload?.kind);
    const node = operand && parsed.getIn([...path, ...operand], true);
    if (!isNode(node) || !node.range || node.range[0] === node.range[1]) return null;
    const [start, end] = node.range;
    spans.push({ id: block.id, start, end: start + yaml.slice(start, end).trimEnd().length });
  }
  return spans.length === count ? spans : null;
}
