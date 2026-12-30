import { personalSavedSecretResourceMutationActionIdV1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionIdsV1';
import { SUPPORTER_CODE_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isPluginWebhookEndpointSigningSecretActionIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointActionIdsV1';
import { readActionSecretInputPaths } from '@happier-dev/protocol/actions/actionInputHintsRuntime';

import { buildFlagIndex, type ActionCliParseTarget } from './fieldFlags';
import { ACTION_CLI_WHOLE_INPUT_FLAG } from './flags';

export const READ_WEBHOOK_SIGNING_SECRET_FLAG = '--read-provider-signing-secret';

type PrivateInputSpec = Parameters<typeof readActionSecretInputPaths>[0] & Readonly<{ id: string }>;

/** CLI argument parsing and help share the same private input declaration. */
export function readPrivateCliInput(spec: PrivateInputSpec): Readonly<{
  paths: readonly string[]; instruction: string; optionalReadFlag?: string;
}> | null {
  const promptOnly = spec.id === SUPPORTER_CODE_APPLY_ACTION_ID_V1;
  const optionalReadFlag = isPluginWebhookEndpointSigningSecretActionIdV1(spec.id) ? READ_WEBHOOK_SIGNING_SECRET_FLAG : undefined;
  if (!promptOnly && !optionalReadFlag && !personalSavedSecretResourceMutationActionIdV1(spec.id)) return null;
  const paths = readActionSecretInputPaths(spec, {}, { includeInactive: true });
  if (!paths.length) return null;
  return {
    paths,
    instruction: promptOnly ? 'Enter the Supporter code at the hidden terminal prompt.'
      : optionalReadFlag ? `Use ${optionalReadFlag} to enter the secret through stdin or a hidden prompt.`
      : 'Secret values are read from stdin or a hidden prompt.',
    ...(optionalReadFlag ? { optionalReadFlag } : {}),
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
    if (!positionalOnly && name === privateInput.optionalReadFlag && token !== name) return instruction;
    if (!positionalOnly && name === ACTION_CLI_WHOLE_INPUT_FLAG) {
      if (!privateInput.optionalReadFlag) return `${instruction} --input-json is unavailable for this command.`;
      const raw = token === name ? tokens[++index] : token.slice(name.length + 1);
      try {
        const input: unknown = JSON.parse(raw ?? '');
        if (input && typeof input === 'object' && paths.some(path => Object.hasOwn(input, path))) return instruction;
      } catch {
        return 'Provide valid JSON without the provider signing secret.';
      }
      continue;
    }
    if (!positionalOnly && paths.some(path => name === `--${path}` || name === `--${path}-json`)) return instruction;
    if (!positionalOnly && token.startsWith('-')) {
      const match = flags.get(name);
      if (match && paths.includes(match.field.path)) return instruction;
      if (match && (match.form === 'value' || match.form === 'json') && !token.includes('=')) index += 1;
      continue;
    }
    positionals += 1;
    if (!target.variadicPositional && positionals > target.positionals.length) return instruction;
  }
  return null;
}
