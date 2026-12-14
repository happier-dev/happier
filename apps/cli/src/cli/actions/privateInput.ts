import { personalSavedSecretResourceMutationActionIdV1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionIdsV1';
import { SUPPORTER_CODE_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readActionSecretInputPaths } from '@happier-dev/protocol/actions/actionInputHintsRuntime';

import { buildFlagIndex, type ActionCliParseTarget } from './fieldFlags';
import { ACTION_CLI_WHOLE_INPUT_FLAG } from './flags';

type PrivateInputSpec = Parameters<typeof readActionSecretInputPaths>[0] & Readonly<{ id: string }>;

/** CLI argument parsing and help share the same private input declaration. */
export function readPrivateCliInput(spec: PrivateInputSpec): Readonly<{ paths: readonly string[]; instruction: string }> | null {
  const promptOnly = spec.id === SUPPORTER_CODE_APPLY_ACTION_ID_V1;
  if (!promptOnly && !personalSavedSecretResourceMutationActionIdV1(spec.id)) return null;
  const paths = readActionSecretInputPaths(spec, {}, { includeInactive: true });
  if (!paths.length) return null;
  return {
    paths,
    instruction: promptOnly ? 'Enter the Supporter code at the hidden terminal prompt.' : 'Secret values are read from stdin or a hidden prompt.',
  };
}

/** Reject value-bearing argv before generic diagnostics can echo those bytes. */
export function secretCliArgumentError(spec: PrivateInputSpec, target: ActionCliParseTarget, tokens: readonly string[]): string | null {
  const privateInput = readPrivateCliInput(spec);
  if (!privateInput) return null;
  const { paths, instruction } = privateInput;
  const flags = buildFlagIndex(target);
  let positionals = 0;
  let positionalOnly = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token === '--') { positionalOnly = true; continue; }
    const name = token.split('=', 1)[0]!;
    if (!positionalOnly && name === ACTION_CLI_WHOLE_INPUT_FLAG) {
      return `${instruction} --input-json is unavailable for this command.`;
    }
    if (!positionalOnly && paths.some(path => name === `--${path}` || name === `--${path}-json`)) return instruction;
    if (!positionalOnly && token.startsWith('-')) {
      const match = flags.get(name);
      if (match && (match.form === 'value' || match.form === 'json') && !token.includes('=')) index += 1;
      continue;
    }
    positionals += 1;
    if (!target.variadicPositional && positionals > target.positionals.length) return instruction;
  }
  return null;
}
