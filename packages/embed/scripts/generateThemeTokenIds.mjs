import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// The colours a host may set are the ones the theme editor offers; Protocol owns that list.
const owner = new URL('../../protocol/src/account/settings/themeProfileTokens.ts', import.meta.url);
const target = new URL('../src/themeTokenIds.ts', import.meta.url);

/**
 * The published copy of the token ids. Embed's published types stay free of Protocol's theme definitions (and the
 * schema types they reach), so the ids are copied here and the commit gate keeps the copy current.
 */
export function renderThemeTokenIds(source) {
  const parsed = ts.createSourceFile('themeProfileTokens.ts', source, ts.ScriptTarget.Latest, true);
  const ids = [];
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'defineEditableThemeColorToken') {
      const argument = node.arguments[0];
      if (argument && ts.isObjectLiteralExpression(argument)) {
        const id = argument.properties.find((property) => ts.isPropertyAssignment(property) && property.name.getText(parsed) === 'id');
        if (id && ts.isPropertyAssignment(id) && ts.isStringLiteral(id.initializer)) ids.push(id.initializer.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  if (ids.length === 0 || new Set(ids).size !== ids.length) throw new Error('Canonical theme color tokens are empty or duplicated');
  return `// Generated from packages/protocol/src/account/settings/themeProfileTokens.ts.\n// Run node packages/embed/scripts/generateThemeTokenIds.mjs --write after owner changes.\nexport const EMBED_COLOR_TOKEN_IDS = ${JSON.stringify(ids.sort(), null, 2)} as const;\nexport type EmbedColorTokenId = typeof EMBED_COLOR_TOKEN_IDS[number];\n`;
}

export async function checkThemeTokenIds() {
  const expected = renderThemeTokenIds(await readFile(owner, 'utf8'));
  const actual = await readFile(target, 'utf8');
  if (actual !== expected) throw new Error('Embed theme color token IDs drifted from the canonical theme token owner');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--write')) await writeFile(target, renderThemeTokenIds(await readFile(owner, 'utf8')));
  else await checkThemeTokenIds();
}
