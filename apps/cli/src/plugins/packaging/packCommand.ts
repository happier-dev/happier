import { createOutputBuilder, dim, errorFrame, ok } from '@happier-dev/cli-common/output';

import { hasFlag, readCommandPositionals, readFlagValue } from '@/cli/commands/shared/argvFlags';
import { printJsonEnvelope, wantsJson } from '@/cli/output/jsonEnvelope';

import type { PackLocalPluginResult } from './pack';

export async function runPluginsPackCommand(args: readonly string[]): Promise<void> {
  const locator = readCommandPositionals(args, {
    startIndex: 1,
    valueFlags: ['--out', '--sdk-registry'],
  })[0] ?? null;
  if (locator === 'help' || hasFlag(args, '--help') || hasFlag(args, '-h')) {
    const { renderPluginHelp } = await import('@/cli/commands/pluginsHelp');
    console.log(renderPluginHelp());
    return;
  }

  let result: PackLocalPluginResult;
  if (locator) {
    const sdkRegistryOrigin = readFlagValue(args, '--sdk-registry');
    const { packLocalPlugin } = await import('./pack');
    result = await packLocalPlugin({
      locator,
      outPath: readFlagValue(args, '--out'),
      ...(sdkRegistryOrigin ? { sdkRegistryOrigin } : {}),
    });
  } else {
    result = {
      ok: false,
      diagnostics: [{
        code: 'plugin_source_missing',
        message: 'Specify a plugin path, for example: happier plugins pack .',
      }],
    };
  }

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
