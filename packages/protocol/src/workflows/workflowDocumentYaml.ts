import type { WorkflowDocumentYamlLocationV1 } from './workflowDocumentSchemasV1.js';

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
