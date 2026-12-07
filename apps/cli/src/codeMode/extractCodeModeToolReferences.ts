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
 * string and template literals intact so commented-out tool calls are ignored.
 */
function stripJsComments(source: string): string {
  let out = '';
  let i = 0;
  let quote: '"' | "'" | '`' | null = null;

  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (quote !== null) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += source[i + 1]!;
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
      out += ch;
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
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      out += ' ';
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

const SEGMENT_RE = /(?:\.([A-Za-z_$][\w$-]*)|\[\s*['"]([^'"]+)['"]\s*\])/y;

function readPropertyChain(source: string, startIndex: number): readonly string[] {
  const segments: string[] = [];
  let cursor = startIndex;
  while (cursor < source.length) {
    while (cursor < source.length && /\s/.test(source[cursor]!)) cursor += 1;
    SEGMENT_RE.lastIndex = cursor;
    const match = SEGMENT_RE.exec(source);
    if (!match) break;
    const segment = match[1] ?? match[2];
    if (segment) segments.push(segment);
    cursor = SEGMENT_RE.lastIndex;
  }
  return segments;
}

/**
 * Visibility-only static extractor for `happier.*`, `mcp.<server>.<tool>`, and
 * literal `tools.call({ source, tool })` references in Workflow `kind: 'code'` scripts.
 *
 * Per PLAN-D1 r2 §9, this is strictly for UI transparency and never acts as an
 * enforcement allowlist or frozen-tool gate.
 */
export function extractCodeModeToolReferences(code: string): CodeModeToolReferences {
  const stripped = stripJsComments(code);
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

  const happierRootRe = /\bhappier(?=\s*(?:\.|\[))/g;
  for (const match of stripped.matchAll(happierRootRe)) {
    const chain = readPropertyChain(stripped, match.index! + match[0].length);
    if (chain.length > 0) {
      addHappier(chain.join('.'));
    }
  }

  const mcpRootRe = /\bmcp(?=\s*(?:\.|\[))/g;
  for (const match of stripped.matchAll(mcpRootRe)) {
    const chain = readPropertyChain(stripped, match.index! + match[0].length);
    if (chain.length >= 2) {
      addMcp(chain[0]!, chain[1]!);
    }
  }

  const toolsCallRe = /\btools\s*\.\s*call\s*\(\s*\{([\s\S]*?)\}\s*\)/g;
  for (const match of stripped.matchAll(toolsCallRe)) {
    const body = match[1] ?? '';
    const sourceMatch = /\bsource\s*:\s*['"]([^'"]+)['"]/.exec(body);
    const toolMatch = /\btool\s*:\s*['"]([^'"]+)['"]/.exec(body);
    if (!sourceMatch || !toolMatch) continue;
    const source = sourceMatch[1]!;
    const tool = toolMatch[1]!;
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
