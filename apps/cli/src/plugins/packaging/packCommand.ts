import { createOutputBuilder, dim, errorFrame, ok } from '@happier-dev/cli-common/output';

import { readCommandPositionals, readFlagValue } from '@/cli/commands/shared/argvFlags';
import { printJsonEnvelope, wantsJson } from '@/cli/output/jsonEnvelope';

export async function runPluginsPackCommand(args: readonly string[]): Promise<void> {
  const locator = readCommandPositionals(args, {
    startIndex: 1,
    valueFlags: ['--out', '--sdk-registry'],
  })[0] ?? null;
  if (!locator || locator === 'help' || locator === '--help' || locator === '-h') {
    const { renderPluginHelp } = await import('@/cli/commands/pluginsHelp');
    console.log(renderPluginHelp());
    return;
  }

  const sdkRegistryOrigin = readFlagValue(args, '--sdk-registry');
  const { packLocalPlugin } = await import('@/plugins/packaging/pack');
  const result = await packLocalPlugin({
    locator,
    outPath: readFlagValue(args, '--out'),
    ...(sdkRegistryOrigin ? { sdkRegistryOrigin } : {}),
  });

  if (wantsJson(args)) {
    if (!result.ok) {
      await printJsonEnvelope(
        {
          ok: false,
          kind: 'plugins_pack',
          error: {
            code: 'pack_failed',
            diagnostics: result.diagnostics,
          },
        },
        { exitCode: 1 },
      );
      return;
    }

    await printJsonEnvelope({
      ok: true,
      kind: 'plugins_pack',
      data: {
        plugin: {
          pluginId: result.pluginId,
          title: result.title,
          version: result.version,
        },
        package: {
          packageRootPath: result.packageRootPath,
          manifestPath: result.manifestPath,
          archivePath: result.archivePath,
          archiveDigest: result.archiveDigest,
          digestPath: result.digestPath,
          archiveSizeBytes: result.archiveSizeBytes,
        },
      },
    });
    return;
  }

  if (!result.ok) {
    console.error(errorFrame('Error:', result.diagnostics.map((diagnostic) => diagnostic.message)));
    process.exitCode = 1;
    return;
  }

  const out = createOutputBuilder();
  out.line(ok(`Packed ${result.title}.`));
  out.line(`  ${dim('Plugin ID:')} ${result.pluginId}`);
  out.line(`  ${dim('Archive:')} ${result.archivePath}`);
  out.line(`  ${dim('Archive digest:')} ${result.archiveDigest}`);
  out.line(`  ${dim('Digest file:')} ${result.digestPath}`);
  console.log(out.render());
}
