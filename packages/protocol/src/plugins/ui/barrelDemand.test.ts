import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../../..', import.meta.url));

describe('@happier-dev/protocol/plugins/ui barrel demand boundary', () => {
  it('excludes parse5, es-module-lexer, artifactHtmlDocumentV1 and hostProvidedProtocolSubpaths from the shared barrel', async () => {
    const result = await build({
      absWorkingDir: repoRoot,
      entryPoints: ['packages/protocol/src/plugins/ui/index.ts'],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      packages: 'external',
      write: false,
      metafile: true,
      logLevel: 'silent',
    });

    const inputs = Object.keys(result.metafile.inputs);
    const externals = Object.values(result.metafile.outputs)
      .flatMap(output => output.imports.filter(edge => edge.external).map(edge => edge.path));

    expect(inputs.filter(path => path.endsWith('/artifactHtmlDocumentV1.ts'))).toEqual([]);
    expect(inputs.filter(path => path.endsWith('/hostModuleAdmission.ts'))).toEqual([]);
    expect(inputs.filter(path => path.endsWith('/hostProvidedProtocolSubpaths.generated.ts'))).toEqual([]);
    expect(externals.filter(specifier => specifier === 'parse5' || specifier.startsWith('es-module-lexer'))).toEqual([]);
  });

  it('excludes the host ActionSpec catalog from hosted-web workflow action-spec lookup bundles', async () => {
    const result = await build({
      absWorkingDir: repoRoot,
      stdin: {
        contents: `export { resolveWorkflowActionSpecLookupSync } from '#protocol-workflow-action-spec-lookup';`,
        resolveDir: `${repoRoot}/packages/protocol/src/workflows`,
        loader: 'ts',
      },
      bundle: true,
      format: 'esm',
      platform: 'browser',
      conditions: ['happier-hosted-web', 'happier-source', 'browser', 'import', 'default'],
      packages: 'external',
      write: false,
      metafile: true,
      logLevel: 'silent',
    });

    const inputs = Object.keys(result.metafile.inputs);
    expect(inputs.filter(path => path.endsWith('/workflowActionSpecLookup.hostedWeb.ts'))).toHaveLength(1);
    expect(inputs.filter(path => path.endsWith('/actionSpecs.ts'))).toEqual([]);
    expect(inputs.filter(path => path.endsWith('/builtInSettingsMetadata.ts'))).toEqual([]);
  });
});
