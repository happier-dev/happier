import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { build } from 'vite';
import { describe, expect, it } from 'vitest';

// The `definePlugin` authoring entry is bundled into browser and React Native hosts,
// so its reachable graph is a realm constraint, not a preference: the budget below is
// what keeps a Node-only or heavy validation graph (ajv/tweetnacl/semver) from silently
// riding along with the manifest authoring surface.
//
// The ceiling is the measured graph, not an aspiration: 180 modules / 1,168,220 bytes, about
// half of it the Zod library. It was 2,661 modules / 17 MB while two helpers were imported from
// the Collection and contribution catalog modules. The room above it is less than `semver`
// (52 kB), the cheapest thing that was severed, so when this trips the answer is to sever the
// owner that came back, not to widen the budget.
const BROWSER_GRAPH_MAX_BYTES = 1_185 * 1024;

describe('definePlugin browser graph', () => {
  it('loads attachment runtime registration fields from the browser-safe Protocol entry', async () => {
    const workspaceRequire = createRequire(resolve(import.meta.dirname, '../../package.json'));
    const protocol = await import(pathToFileURL(workspaceRequire.resolve(
      '@happier-dev/protocol/plugins/contributions/composer-attachments',
    )).href);

    expect(protocol.COMPOSER_ATTACHMENT_RUNTIME_REGISTRATION_FIELDS_V1).toEqual([
      'prepareForSend',
      'resolveForDispatch',
      'resolveForDispatchV2',
      'afterMessageAccepted',
    ]);
  });

  it('keeps manifest authoring validation out of Collection and full Action runtime modules', async () => {
    const sdkEntry = resolve(import.meta.dirname, './definePlugin.ts');
    const emittedModules = new Set<string>();
    const emittedChunkNames: string[] = [];
    let emittedBytes = 0;

    await build({
      configFile: resolve(import.meta.dirname, '../vitest.source.config.ts'),
      logLevel: 'silent',
      plugins: [{
        name: 'define-plugin-browser-graph',
        generateBundle(_outputOptions, bundle) {
          for (const id of this.getModuleIds()) emittedModules.add(id);
          for (const output of Object.values(bundle)) {
            if (output.type !== 'chunk') continue;
            emittedChunkNames.push(output.fileName);
            emittedBytes += Buffer.byteLength(output.code);
          }
        },
      }],
      build: {
        minify: false,
        target: 'es2022',
        write: false,
        rollupOptions: {
          input: sdkEntry,
          preserveEntrySignatures: 'strict',
          output: {
            format: 'es',
            inlineDynamicImports: true,
          },
        },
      },
    });

    const forbiddenModules = [...emittedModules].filter((id) => (
      id.includes('node:')
      || id.includes('__vite-browser-external')
      || id.includes('/crypto/accountScopedCipher.')
      || id.includes('/machines/identity/installationIdentity.')
      || id.includes('/tweetnacl/')
      // Named so a regression reports the owner that came back rather than only a byte
      // count. The AJV JSON Schema compiler belongs to `plugins/actions/jsonSchemaValidation`
      // and the composable-schema DSL to `plugins/actions/protocolComposableSchema`;
      // authoring a schema needs the second, never the first. `semver` and the manifest
      // ingest barrel arrive together the moment anything on this path imports
      // `@happier-dev/protocol/plugins/manifest` for an id schema.
      || id.includes('/ajv/')
      || id.includes('/ajv-formats/')
      || id.includes('/semver/')
      || id.includes('/protocol/src/plugins/manifest/')
      // Targeted contribution points share only Action's small surface/danger
      // vocabulary. Pulling the full Action declaration grammar drags its
      // daemon-only validation graph into browser and React Native hosts.
      || id.includes('/protocol/src/plugins/actions/v2.')
    ));
    expect(forbiddenModules).toEqual([]);
    // `inlineDynamicImports` fuses the browser realm into one chunk, so this counts the
    // emitted output chunks: it proves `emittedBytes` measures the whole graph instead of
    // one arbitrary slice of it. Counting module ids here (the reachable graph is
    // hundreds of modules) made this assertion unsatisfiable and short-circuited the
    // budget below, which had therefore never executed.
    expect(emittedChunkNames).toHaveLength(1);
    expect(emittedBytes).toBeLessThanOrEqual(BROWSER_GRAPH_MAX_BYTES);
  }, 60_000);
});
