import { BUNDLED_ACTION_CLI_HELP } from '@/plugins/projection/registry/sources/generatedBundledActionCliHelp';
import { listActionCliHelpUsageLines, renderActionCliRootHelpFromDeclarations } from './helpDeclarations';
import { findActionCliCommandPattern } from './commandPatterns';
import { renderActionCliHelpModel } from './helpModel';
import { printJsonEnvelope, wantsJson } from '@/cli/output/jsonEnvelope';
import { actionCliEnvelopeKind } from './commandPresentationMetadata';
import { IMAGE_JSON_FLAG, TEAM_LOGO_SET_PATH, teamLogoFileOption } from '@/cli/commands/teams/teamLogoCliOptions';

export function listPublishedActionCliUsageLinesForRoot(path: readonly string[]): readonly string[] {
  return listActionCliHelpUsageLines(path, BUNDLED_ACTION_CLI_HELP);
}

export function renderPublishedActionCliRootHelp(root: string, prefix: readonly string[] = [root]): string {
  return renderActionCliRootHelpFromDeclarations(root, prefix, BUNDLED_ACTION_CLI_HELP);
}

export async function printPublishedActionCliHelp(args: readonly string[], options: Readonly<{ rootOnly?: boolean; exactOnly?: boolean }> = {}): Promise<boolean> {
  const command = options.rootOnly ? null : findActionCliCommandPattern(args, BUNDLED_ACTION_CLI_HELP);
  const root = args[0] ?? '';
  if (!command && options.exactOnly) return false;
  if (!command && !BUNDLED_ACTION_CLI_HELP.some((candidate) => candidate.path[0] === root)) return false;
  let model = command?.help;
  if (model && command?.path.length === TEAM_LOGO_SET_PATH.length
    && TEAM_LOGO_SET_PATH.every((segment, index) => command.path[index] === segment)) {
    const options = [...model.options];
    const imageRow = options.findIndex((row) => row.label.includes(`${IMAGE_JSON_FLAG} <json>`));
    options.splice(imageRow < 0 ? options.length : imageRow + 1, 0, teamLogoFileOption);
    model = { ...model, options };
  }
  const help = model ? renderActionCliHelpModel(model) : renderPublishedActionCliRootHelp(root);
  if (wantsJson(args)) {
    await printJsonEnvelope({ ok: true, kind: command?.envelopeKind ?? actionCliEnvelopeKind([root]), data: { help } });
  } else console.log(help);
  return true;
}
