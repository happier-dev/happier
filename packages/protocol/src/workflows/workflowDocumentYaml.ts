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

/** Splice parsed value ranges so the writer can keep the author's surrounding bytes. */
export async function editWorkflowYamlLocatorsV1(yaml: string, current: WorkflowDefinitionV1,
  updated: WorkflowDefinitionV1, leafIds: readonly string[]): Promise<string | null> {
  const { isNode, parseDocument } = await loadYaml();
  const parsed = parseDocument(yaml, { strict: true, uniqueKeys: true, merge: false });
  if (parsed.errors.length || parsed.warnings.length) return null;

  const edits = new Set(leafIds);
  const replacements = new Map(walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(updated)).flatMap(leaf => {
    if (leaf.kind !== 'action' || !edits.has(leaf.id)) return [];
    const locator = readWorkflowLocatorV1(leaf);
    return locator === null ? [] : [[leaf.id, JSON.stringify(locator)] as const];
  }));
  type Path = (string | number)[];
  const pending: { block: WorkflowBlock; path: Path }[] = [];
  for (const key of ['blocks', 'onRunFailure', 'alwaysAtEnd'] as const) {
    current[key]?.forEach((block, index) => pending.push({ block, path: ['definition', key, index] }));
  }
  const spans: { start: number; end: number; text: string }[] = [];
  while (pending.length && replacements.size) {
    const { block, path } = pending.pop()!;
    for (const children of workflowChildLists(block)) {
      children.blocks.forEach((child, index) => pending.push({ block: child, path: [...path, ...children.path, index] }));
    }
    if (block.kind === 'loop' && block.repetition.kind === 'evaluate') {
      pending.push({ block: block.repetition.evaluator, path: [...path, 'repetition', 'evaluator'] });
    }
    if (block.kind !== 'action') continue;
    const text = replacements.get(block.id);
    if (text === undefined) continue;
    const operand = readWorkflowLocatorOperandPathV1(block.input.payload?.kind);
    const node = operand && parsed.getIn([...path, ...operand], true);
    if (!isNode(node) || !node.range || node.range[0] === node.range[1]) return null;
    const [start, end] = node.range;
    spans.push({ start, end: start + yaml.slice(start, end).trimEnd().length, text });
    replacements.delete(block.id);
  }
  if (spans.length !== edits.size) return null;
  let output = yaml;
  for (const { start, end, text } of spans.sort((a, b) => b.start - a.start)) {
    output = output.slice(0, start) + text + output.slice(end);
  }
  return output;
}
