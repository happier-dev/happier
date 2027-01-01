export type CodeModeMcpToolReference = Readonly<{
  server: string;
  tool: string;
  qualified: string;
}>;

export type CodeModeToolReferences = Readonly<{
  happierActions: readonly string[];
  mcpTools: readonly CodeModeMcpToolReference[];
  all: readonly string[];
}>;

/**
 * Strips single-line (`// ...`) and block (`/* ... *\/`) comments while keeping
 * literal arguments in text and masking them in codeOnly to locate call starts.
 */
function scanJsToolReferences(source: string): { text: string; codeOnly: string } {
  let text = '';
  let codeOnly = '';
  let i = 0;
  let quote: '"' | "'" | '`' | null = null;
  const substitutionDepths: number[] = [];

  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (quote !== null) {
      text += ch;
      codeOnly += ' ';
      if (ch === '\\' && i + 1 < source.length) {
        text += source[i + 1]!;
        codeOnly += ' ';
        i += 2;
        continue;
      }
      if (quote === '`' && ch === '$' && next === '{') {
        substitutionDepths.push(1);
        quote = null;
        text += next;
        codeOnly += '{';
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      text += ch;
      codeOnly += ' ';
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') {
          text += '\n';
          codeOnly += '\n';
        }
        i += 1;
      }
      i += 2;
      text += ' ';
      codeOnly += ' ';
      continue;
    }

    if (substitutionDepths.length > 0) {
      const current = substitutionDepths.length - 1;
      if (ch === '{') substitutionDepths[current] = substitutionDepths[current]! + 1;
      if (ch === '}') {
        const remaining = substitutionDepths[current]! - 1;
        if (remaining === 0) {
          substitutionDepths.pop();
          quote = '`';
        } else {
          substitutionDepths[current] = remaining;
        }
      }
    }
    text += ch;
    codeOnly += ch;
    i += 1;
  }

  return { text, codeOnly };
}

const SEGMENT_RE = /(?:(?:\?\.|\.)\s*([A-Za-z_$][\w$-]*)|(?:\?\.\s*)?\[\s*(['"])([^'"]+)\2\s*\])/y;

function readPropertyChain(source: string, startIndex: number) {
  const segments: string[] = [];
  let cursor = startIndex;
  while (cursor < source.length) {
    while (cursor < source.length && /\s/.test(source[cursor]!)) cursor += 1;
    SEGMENT_RE.lastIndex = cursor;
    const match = SEGMENT_RE.exec(source);
    if (!match) break;
    const segment = match[1] ?? match[3];
    if (segment) segments.push(segment);
    cursor = SEGMENT_RE.lastIndex;
  }
  return { segments, end: cursor };
}

function readCallSelectors(text: string, codeOnly: string, start: number) {
  const property = /\s*(?:([A-Za-z_$][\w$]*)|(['"])([^'"\\]*)\2)\s*:\s*/y;
  const emptyOrUnrelatedShorthand = /^\s*(?:(?!source\b)[A-Za-z_$][\w$]*)?\s*$/;
  const literal = /(?:(['"])([^'"\\]+)\1|`((?:[^`\\$]|\$(?!\{))+)`)\s*(?=[,}])/y;
  const values: { source?: string; tool?: string } = { source: 'happier' };
  let propertyStart = start;
  let depth = 0;
  for (let cursor = start; cursor < codeOnly.length; cursor += 1) {
    const char = codeOnly[cursor];
    if (depth === 0 && (char === ',' || char === '}')) {
      property.lastIndex = propertyStart;
      const match = property.exec(text);
      const key = match?.[1] ?? match?.[3];
      if (key === 'source' || key === 'tool') {
        literal.lastIndex = property.lastIndex;
        const value = literal.exec(text);
        values[key] = value?.[2] ?? value?.[3];
      } else if (!match && !emptyOrUnrelatedShorthand.test(text.slice(propertyStart, cursor))) {
        // A computed property, spread or source shorthand can supply a source.
        values.source = undefined;
      }
      if (char === '}') return values;
      propertyStart = cursor + 1;
    } else if (char === '(' || char === '[' || char === '{') {
      depth += 1;
    } else if (char === ')' || char === ']' || char === '}') {
      depth -= 1;
    }
  }
  return {};
}

/**
 * Visibility-only static extractor for `happier.*`, `mcp.<server>.<tool>`, and
 * literal `tools.call({ source, tool })` references, including the default Happier source, in Workflow `kind: 'code'` scripts.
 *
 * Per PLAN-D1 r2 §9, this is strictly for UI transparency and never acts as an
 * enforcement allowlist or frozen-tool gate.
 */
export function extractCodeModeToolReferences(code: string): CodeModeToolReferences {
  const { text, codeOnly } = scanJsToolReferences(code);
  const happierActions: string[] = [];
  const happierSeen = new Set<string>();
  const mcpTools: CodeModeMcpToolReference[] = [];
  const mcpSeen = new Set<string>();

  const addHappier = (actionId: string) => {
    const trimmed = actionId.trim();
    if (!trimmed || happierSeen.has(trimmed)) return;
    happierSeen.add(trimmed);
    happierActions.push(trimmed);
  };

  const addMcp = (server: string, tool: string) => {
    const s = server.trim();
    const t = tool.trim();
    if (!s || !t) return;
    const qualified = `mcp.${s}.${t}`;
    if (mcpSeen.has(qualified)) return;
    mcpSeen.add(qualified);
    mcpTools.push({ server: s, tool: t, qualified });
  };

  const happierRootRe = /\bhappier(?=\s*(?:\?\.|\.|\[))/g;
  for (const match of codeOnly.matchAll(happierRootRe)) {
    const { segments: chain } = readPropertyChain(text, match.index! + match[0].length);
    if (chain.length > 0) {
      addHappier(chain.join('.'));
    }
  }

  const mcpRootRe = /\bmcp(?=\s*(?:\?\.|\.|\[))/g;
  for (const match of codeOnly.matchAll(mcpRootRe)) {
    const { segments: chain } = readPropertyChain(text, match.index! + match[0].length);
    if (chain.length >= 2) {
      addMcp(chain[0]!, chain[1]!);
    }
  }

  const toolsRootRe = /(?<![\w$])tools(?=\s*(?:\?\.|\.|\[))/g;
  const callObjectStart = /(?:\?\.\s*)?\(\s*\{/y;
  for (const match of codeOnly.matchAll(toolsRootRe)) {
    let previous = match.index! - 1;
    while (previous >= 0 && /\s/.test(codeOnly[previous]!)) previous -= 1;
    if (codeOnly[previous] === '.' && codeOnly.slice(previous - 2, previous + 1) !== '...') continue;

    const { segments, end } = readPropertyChain(text, match.index! + match[0].length);
    if (segments.length !== 1 || segments[0] !== 'call') continue;
    callObjectStart.lastIndex = end;
    if (!callObjectStart.test(text)) continue;
    const { source, tool } = readCallSelectors(text, codeOnly, callObjectStart.lastIndex);
    if (!source || !tool) continue;
    if (source === 'happier') {
      addHappier(tool);
    } else {
      addMcp(source, tool);
    }
  }

  const all = [
    ...happierActions.map((action) => `happier.${action}`),
    ...mcpTools.map((item) => item.qualified),
  ];

  return { happierActions, mcpTools, all };
}
