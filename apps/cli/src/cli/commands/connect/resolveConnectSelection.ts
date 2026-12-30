import type { PluginConnectedAccountAuthenticationModeV2 } from '@happier-dev/protocol';
import { resolveCanonicalAgentIdFromFlavor } from '@happier-dev/agents/resolveAgentIdFromFlavor';

import { resolveCatalogAgentConnectedServiceIds } from '@/agent/catalog/registry';
import { legacyServiceIdFor, localizedText, type ConnectTarget } from './help';
import type { ConnectParsedOptions } from './parseConnectArgs';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

type Mode = PluginConnectedAccountAuthenticationModeV2;

/** The options that choose how to sign in. `--paste` and `--no-open` only change how a browser sign-in runs. */
const MODE_OPTIONS = [
  { option: 'device', flag: '--device', fits: (mode: Mode) => mode.kind === 'oauthDeviceCode' },
  { option: 'oauth', flag: '--oauth', fits: (mode: Mode) => mode.kind === 'oauthAuthorizationCode' },
  { option: 'setupToken', flag: '--setup-token', fits: (mode: Mode) => mode.id === 'setup-token' },
  { option: 'apiKey', flag: '--api-key', fits: (mode: Mode) => mode.kind === 'manual' && mode.apiKey === true },
  { option: 'token', flag: '--token', fits: (mode: Mode) => mode.kind === 'manual' && mode.id !== 'setup-token'
    && (mode.id === 'token' || mode.apiKey !== true && mode.fields.some(field => field.id === 'token')) },
  { option: 'import', flag: '--import', fits: (mode: Mode) => mode.id === 'native-import' },
] as const;

/** The mode the options choose among those one service declares, its default first; `null` when it has none that fits. */
function findConnectMode(target: ConnectTarget, options: ConnectParsedOptions): Mode | null {
  const { modes, defaultModeId } = target.descriptor.authentication;
  const ordered = [...modes].sort((left, right) => Number(right.id === defaultModeId) - Number(left.id === defaultModeId));
  const chosen = readChosenModeOptions(options);
  if (chosen.length === 0 && !options.modeId) return ordered[0] ?? null;
  return ordered.find(mode => (!options.modeId || mode.id === options.modeId) && chosen.every(({ fits }) => fits(mode))) ?? null;
}

function readChosenModeOptions(options: ConnectParsedOptions) {
  const chosen = MODE_OPTIONS.filter(({ option }) => options[option]);
  // Device sign-in is a way to run the browser sign-in, so both together mean the device.
  return chosen.some(({ option }) => option === 'device') ? chosen.filter(({ option }) => option !== 'oauth') : chosen;
}

/**
 * The services behind the word after `connect`: a service, or an Agent, which stands for the released services its
 * catalog entry declares, in that order (`claude` is the subscription, then the Anthropic key).
 */
export function resolveConnectTargets(
  targets: readonly ConnectTarget[],
  word: string,
): readonly ConnectTarget[] {
  const byName = (name: string): readonly ConnectTarget[] => {
    const matches = targets.filter(target => target.aliases.some(alias => alias.toLowerCase() === name));
    return matches.length === 1 ? matches : [];
  };
  const name = word.trim().toLowerCase();
  const service = byName(name);
  if (service.length > 0) return service;
  const agentId = resolveCanonicalAgentIdFromFlavor(name) ?? name;
  const sameNamed = byName(agentId);
  if (sameNamed.length > 0) return sameNamed;
  return resolveCatalogAgentConnectedServiceIds(agentId)
    .flatMap(serviceId => targets.filter(target => legacyServiceIdFor(target.service) === serviceId));
}

/** These services, or only the one the options choose (`claude --api-key` is the Anthropic key alone). */
export function filterConnectTargets(
  targets: readonly ConnectTarget[],
  word: string,
  options: ConnectParsedOptions,
): readonly ConnectTarget[] {
  return readChosenModeOptions(options).length > 0 || options.modeId ? [selectConnectMode(targets, word, options).target] : targets;
}

/** The first of these services that takes the chosen options, with its mode. A refusal names the options that work. */
export function selectConnectMode(
  targets: readonly ConnectTarget[],
  word: string,
  options: ConnectParsedOptions,
): Readonly<{ target: ConnectTarget; modeId: string }> {
  const chosen = readChosenModeOptions(options);
  if (chosen.length > 1) throw new Error(`Choose only one of: ${chosen.map(({ flag }) => flag).join(', ')}.`);
  for (const target of targets) {
    const mode = findConnectMode(target, options);
    if (mode) return { target, modeId: mode.id };
  }
  const offered = targets.flatMap(target => target.descriptor.authentication.modes.map(mode => {
    const option = MODE_OPTIONS.find(({ fits }) => fits(mode))?.flag ?? `--mode ${mode.id}`;
    return `  ${readCliToolName()} connect ${word} ${option}  ${localizedText(mode.title) || localizedText(target.descriptor.title)}`;
  }));
  const refused = [...(options.modeId ? [`--mode ${options.modeId}`] : []), ...chosen.map(({ flag }) => flag)].join(' ');
  throw new Error([`${word} can't be connected with ${refused}. Use one of:`, ...new Set(offered)].join('\n'));
}
