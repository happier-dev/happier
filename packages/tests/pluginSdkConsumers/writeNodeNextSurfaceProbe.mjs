import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import ts from 'typescript';

import {
  classifyPackedNormalSurface,
  readCanonicalAuthorSurfaceInventory,
  renderNormalSurfaceProbeSource,
} from './run-probes.mjs';

const [packageRoot, sourcePath, inventoryPath] = process.argv.slice(2);
if (!packageRoot || !sourcePath) throw new Error('Expected installed SDK root and probe source path');

const inventoryContract = await readCanonicalAuthorSurfaceInventory(inventoryPath);
const classifiedSurface = await classifyPackedNormalSurface(packageRoot, inventoryContract);
const publicTypes = new Map();
for (const [entrypoint, symbols] of Object.entries(classifiedSurface)) {
  for (const { name, runtime } of symbols) {
    if (!runtime && !publicTypes.has(name)) publicTypes.set(name, entrypoint);
  }
}

// Constraints printed by the declaration classifier can name a type from a
// different public entrypoint. Resolve those names in the consumer's imports.
function findSupplementalTypeImports(symbols) {
  const localTypes = new Set(symbols.filter(({ runtime }) => !runtime).map(({ name }) => name));
  const imports = new Map();
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true);
  for (const { typeArguments = [] } of symbols) {
    for (const argument of typeArguments) {
      scanner.setText(argument);
      for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
        if (token !== ts.SyntaxKind.Identifier) continue;
        const name = scanner.getTokenValue();
        const entrypoint = publicTypes.get(name);
        if (entrypoint === undefined || localTypes.has(name)) continue;
        if (!imports.has(entrypoint)) imports.set(entrypoint, new Set());
        imports.get(entrypoint).add(name);
      }
    }
  }
  return imports;
}
// A consumer can use each public entrypoint independently, including names
// shared by a barrel and its leaf. Keep each entrypoint's checks in its own
// module so those imports and the control-flow analysis stay scoped to it.
const entrypointImports = [];
for (const [index, [entrypoint, symbols]] of Object.entries(classifiedSurface).entries()) {
  const name = `surface-${index}`;
  await writeFile(
    join(dirname(sourcePath), `${name}.ts`),
    renderNormalSurfaceProbeSource({ [entrypoint]: symbols }, {
      includeSuccessMarker: false,
      supplementalTypeImports: findSupplementalTypeImports(symbols),
    }),
    'utf8',
  );
  entrypointImports.push(`await import("./${name}.js");`);
}
entrypointImports.push('console.log("normal-surface:contract-ok");', 'export {};', '');
await writeFile(sourcePath, entrypointImports.join('\n'), 'utf8');
