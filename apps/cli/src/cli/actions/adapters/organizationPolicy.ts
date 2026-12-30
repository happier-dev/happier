import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { loadOrganizationPolicyDraft } from '@happier-dev/cli-common/organizationPolicy/readOrganizationPolicyFile';
import { loadCliOrganizationPolicy } from '@/configuration/organizationPolicy';
import { executeOrganizationPolicyAction } from '@happier-dev/protocol/organizationPolicy/executeOrganizationPolicyAction';
import type { OrganizationPolicyProjection } from '@happier-dev/protocol/organizationPolicy/organizationPolicyProjection';
import {
  isOrganizationPolicyActionId,
  ORGANIZATION_POLICY_ACTION_IDS,
  ORGANIZATION_POLICY_CLI_ROOT,
  ORGANIZATION_POLICY_SHOW_ACTION_ID,
  ORGANIZATION_POLICY_TEMPLATES_ACTION_ID,
} from '@happier-dev/protocol/actions/specs/organizationPolicyActionIdsV1';
import type { OrganizationPolicyActionInput } from '@happier-dev/protocol/actions/specs/organizationPolicy';
import { resolveAdmittedActionCliCommand } from '@/cli/commandRegistry';
import { argvBeforeOptionTerminator, hasFlagValue, readRepeatedFlagValues } from '@/cli/commands/shared/argvFlags';
import { printJsonEnvelope, wantsJson } from '@/cli/output/jsonEnvelope';
import { resolveAbsolutePathFromWorkingDirectory } from '@/utils/path/expandHomeDirPath';
import { actionCliEnvelopeKind } from '../commandPresentationMetadata';
import { ACTION_CLI_HELP_FLAGS, composeActionCliInput, parseActionCliInput, stripCliOwnedFlags } from '../parseCommandInput';
import { buildActionCliHelpModel, renderActionCliHelpModel } from '../singleCommandHelp';

const FILE_FLAG = '--file';
const OUTPUT_DIR_FLAG = '--output-dir';

function readOncePath(argv: readonly string[], flag: string): string | undefined {
  if (!hasFlagValue(argv, flag)) return undefined;
  const values = readRepeatedFlagValues(argv, flag, { valueName: 'path' });
  if (values.length !== 1) throw new Error('invalid_arguments');
  const path = resolveAbsolutePathFromWorkingDirectory(values[0]!);
  if (path === null) throw new Error('invalid_arguments');
  return path;
}

export async function runOrganizationPolicyCli(argv: readonly string[]): Promise<void> {
  const json = wantsJson(argv);
  const command = await resolveAdmittedActionCliCommand(argv);
  const kind = command ? actionCliEnvelopeKind(command.path) : ORGANIZATION_POLICY_CLI_ROOT;
  const fail = async (error: Readonly<{
    code: string;
    path?: string;
    issueCode?: string;
    source?: Extract<OrganizationPolicyProjection, { status: 'invalid' }>['source'];
  }>) => {
    if (json) {
      await printJsonEnvelope({ ok: false, kind, error });
      return;
    }
    const source = error.source
      ? ` [${error.source.kind}${error.source.shadowedFile ? ', shadows policy file' : ''}]`
      : '';
    process.stderr.write(`${error.code}${error.path ? ` at ${error.path}` : ''}${error.issueCode ? ` (${error.issueCode})` : ''}${source}\n`);
    process.exitCode = 1;
  };
  const help = ACTION_CLI_HELP_FLAGS.some(flag => argvBeforeOptionTerminator(argv).includes(flag));
  if (!command || !isOrganizationPolicyActionId(command.actionId)) {
    if (!help && argv.length > 1 && argv[1] !== 'help') return await fail({ code: 'invalid_arguments' });
    const subcommands = ORGANIZATION_POLICY_ACTION_IDS.map(id => id.slice(kind.length + 1)).join(' | ');
    const usage = `Usage: happier ${kind} <${subcommands}>`;
    if (json) await printJsonEnvelope({ ok: true, kind, data: { help: usage } });
    else console.log(usage);
    return;
  }
  const actionId = command.actionId;
  const readsDraft = actionId !== ORGANIZATION_POLICY_SHOW_ACTION_ID;
  const writesTemplates = actionId === ORGANIZATION_POLICY_TEMPLATES_ACTION_ID;
  if (help) {
    const model = buildActionCliHelpModel(command);
    const text = renderActionCliHelpModel({
      ...model,
      options: [
        ...model.options.filter(option => !option.label.startsWith('--machine-id')),
      ],
      cliOptions: [
        ...model.cliOptions,
        ...(readsDraft ? [{ label: `${FILE_FLAG} <path>`, description: 'Read draft JSON from a local file' }] : []),
        ...(writesTemplates ? [{ label: `${OUTPUT_DIR_FLAG} <path>`, description: 'Create template files in this directory' }] : []),
      ],
    });
    if (json) await printJsonEnvelope({ ok: true, kind, data: { help: text } });
    else console.log(text);
    return;
  }
  const operands = argv.slice(command.path.length);
  const options = argvBeforeOptionTerminator(operands);
  let file: string | undefined;
  let outputDirectory: string | undefined;
  try {
    if (readsDraft) file = readOncePath(options, FILE_FLAG);
    if (writesTemplates) outputDirectory = readOncePath(options, OUTPUT_DIR_FLAG);
  } catch {
    return await fail({ code: 'invalid_arguments' });
  }
  const parsed = parseActionCliInput(command, stripCliOwnedFlags(operands, {
    valueFlags: [
      ...(readsDraft ? [FILE_FLAG] : []),
      ...(writesTemplates ? [OUTPUT_DIR_FLAG] : []),
    ],
  }));
  if (!parsed.ok) return await fail({ code: parsed.code });
  const composed = composeActionCliInput({
    parsed,
    canonicalSchema: command.spec.inputSchema,
    callerSchema: command.callerSchema,
    context: { actionId, invocationId: actionId, commandPath: command.path, output: json ? 'json' : 'human' },
  });
  if (!composed.ok) return await fail({ code: composed.code });
  const { machineId, draftJson, format } = composed.input as OrganizationPolicyActionInput;
  if (machineId !== undefined || (file !== undefined && draftJson !== undefined)) {
    return await fail({ code: 'invalid_arguments' });
  }
  const result = executeOrganizationPolicyAction(actionId, { draftJson, format }, loadCliOrganizationPolicy,
    file === undefined ? undefined : loadOrganizationPolicyDraft(file));
  if (result.status === 'invalid') {
    return await fail({ code: 'organization_policy_invalid', ...result.error, ...('source' in result ? { source: result.source } : {}) });
  }
  if (result.status === 'unavailable') return await fail({ code: result.reason });
  if (result.status === 'ready') {
    if (outputDirectory === undefined && !json) {
      for (const { xml } of result.documents) await new Promise<void>((done, reject) => {
        process.stdout.write(xml, error => error ? reject(error) : done());
      });
      return;
    }
    if (outputDirectory !== undefined) {
      try {
        for (const { fileName, xml } of result.documents) {
          await writeFile(join(outputDirectory, fileName), xml, { flag: 'wx' });
        }
      } catch (error) {
        const exists = typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST';
        return await fail({ code: exists ? 'output_exists' : 'output_unwritable' });
      }
      const fileNames = result.documents.map(document => document.fileName);
      if (json) await printJsonEnvelope({ ok: true, kind, data: { fileNames } });
      else console.log(fileNames.join('\n'));
      return;
    }
  }
  if (json) await printJsonEnvelope({ ok: true, kind, data: result });
  else console.log(JSON.stringify(result, null, 2));
  const requiredPlugins = actionId === ORGANIZATION_POLICY_SHOW_ACTION_ID && result.status === 'loaded'
    ? result.policy.plugins?.required : undefined;
  if (requiredPlugins?.length) {
    const [{ readMissingRequiredPluginIds }, { configuration }] = await Promise.all([
      import('@/plugins/daemon/requiredPlugins'), import('@/configuration')]);
    const missing = await readMissingRequiredPluginIds(requiredPlugins, configuration.happyHomeDir);
    if (missing.length > 0) process.stderr.write(`Required plugins not installed on this computer: ${missing.join(', ')}. The daemon log says why.\n`);
  }
}
