import { parse, type CallExpression, type Expression, type Node } from 'acorn';

export type CodeModeMcpToolReference = Readonly<{
  server: string;
  tool: string;
  qualified: string;
}>;

export type CodeModeToolReferences = Readonly<{
  happierActions: readonly string[];
  mcpTools: readonly CodeModeMcpToolReference[];
  all: readonly string[];
  hasDynamicCalls: boolean;
}>;

const dynamic = Symbol('dynamic');

function readConstant(expression: Expression) {
  if (expression.type === 'Literal') return expression.value;
  if (expression.type === 'TemplateLiteral' && expression.expressions.length === 0) {
    return expression.quasis[0]?.value.cooked;
  }
  return dynamic;
}

function readProperty(key: Expression, computed: boolean): string | typeof dynamic {
  if (!computed && key.type === 'Identifier') return key.name;
  const value = readConstant(key);
  return value === dynamic || typeof value === 'object' && value !== null ? dynamic : String(value);
}

function readCallee(expression: CallExpression['callee']) {
  const segments: (string | typeof dynamic)[] = [];
  let node = expression;
  while (node.type === 'MemberExpression' || node.type === 'ChainExpression') {
    if (node.type === 'ChainExpression') {
      node = node.expression;
    } else {
      if (node.property.type === 'PrivateIdentifier') return undefined;
      segments.unshift(readProperty(node.property, node.computed));
      node = node.object;
    }
  }
  return node.type === 'Identifier' ? { root: node.name, segments } : undefined;
}

function readCallObject(argument: CallExpression['arguments'][number] | undefined): {
  source: string | typeof dynamic;
  tool: string | typeof dynamic;
} | null {
  if (!argument) return null;
  if (argument.type !== 'ObjectExpression') return { source: dynamic, tool: dynamic };

  let source: string | typeof dynamic = 'happier';
  let tool: string | typeof dynamic = '';
  for (const property of argument.properties) {
    const key = property.type === 'SpreadElement' ? dynamic : readProperty(property.key, property.computed);
    if (key === dynamic || key === '__proto__' && property.type === 'Property' && !property.computed && !property.shorthand) {
      // A spread or a computed key may replace either option. Later explicit
      // properties can still determine the selectors.
      source = dynamic;
      tool = dynamic;
    } else if (property.type === 'Property' && (key === 'source' || key === 'tool')) {
      const value = property.kind === 'init' ? readConstant(property.value) : dynamic;
      if (key === 'source') source = typeof value === 'string' || value === dynamic ? value : 'happier';
      else tool = typeof value === 'string' || value === dynamic ? value : '';
    }
  }
  return { source, tool };
}

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && 'type' in value;
}

function* walkCalls(root: Node): Generator<CallExpression> {
  const pending = [root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.type === 'CallExpression') yield node as CallExpression;
    const children: unknown[] = Object.values(node).flat();
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index];
      if (isNode(child)) pending.push(child);
    }
  }
}

/** Best-effort disclosure of direct Workflow Code tool calls. The preview grants no access. */
export function extractCodeModeToolReferences(code: string): CodeModeToolReferences {
  const happierActions = new Set<string>();
  const mcpTools = new Map<string, CodeModeMcpToolReference>();
  let hasDynamicCalls = false;
  function addCall(source: string | typeof dynamic, tool: string | typeof dynamic) {
    if (tool === '') return;
    if (source === dynamic || tool === dynamic) {
      hasDynamicCalls = true;
    } else if (source === 'happier') {
      happierActions.add(tool);
    } else if (source) {
      const qualified = `mcp.${source}.${tool}`;
      mcpTools.set(qualified, { server: source, tool, qualified });
    }
  }

  let script;
  try {
    // Match the worker's strict async function body, including its injected parameters.
    script = parse(`async function __workflow(input, steps, trigger, tools, happier, mcp, console, signal) {\n"use strict";\n${code}\n}`,
      { ecmaVersion: 'latest' });
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { happierActions: [], mcpTools: [], all: [], hasDynamicCalls: false };
  }

  for (const call of walkCalls(script)) {
    const callee = readCallee(call.callee);
    if (!callee) continue;
    const { root, segments } = callee;
    const [first, second] = segments;
    if (root === 'happier' && !segments.includes('then')) {
      addCall('happier', segments.includes(dynamic) ? dynamic : segments.join('.'));
    } else if (root === 'mcp' && segments.length === 2 && first !== undefined && second !== undefined && !segments.includes('then')) {
      addCall(first, second);
    } else if (root === 'tools' && segments.length === 1) {
      if (first === 'call') {
        const selectors = readCallObject(call.arguments[0]);
        if (selectors) addCall(selectors.source, selectors.tool);
      } else if (first === dynamic) {
        hasDynamicCalls = true;
      }
    }
  }

  const all = [...Array.from(happierActions, action => `happier.${action}`), ...mcpTools.keys()];
  return { happierActions: [...happierActions], mcpTools: [...mcpTools.values()], all, hasDynamicCalls };
}
