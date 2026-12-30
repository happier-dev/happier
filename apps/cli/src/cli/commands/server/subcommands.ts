import chalk from 'chalk';
import { parseApplicationUrl } from '@happier-dev/cli-common/homeTarget';
import { HomeApplicationOriginV1Schema, isHomeApplicationTransportDowngrade } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import { warnAboutPrivateHomeHttp } from '@/server/warnAboutPrivateHomeHttp';

import { configuration, reloadConfiguration } from '@/configuration';
import { resolveServerProfileApiUrl } from '@/configuration/serverSelection';
import {
  addServerProfile,
  describeNoActiveHome,
  getActiveServerProfile,
  getServerProfile,
  listServerProfiles,
  readSavedServerProfileCertificateTarget,
  removeServerProfile,
  setServerProfileEndpointsById,
  setServerProfileClientCertificate,
  type ServerProfile,
  upsertServerProfileByUrl,
  useServerProfile,
} from '@/server/serverProfiles';
import type { EphemeralResolvedServerSelection } from '@/server/serverSelection';
import { probeServerVersion, type ProbeServerVersionResult } from '@/server/serverTest';
import {
  prepareHomeClientCertificateFiles,
  readHomeHttpsOrigin,
} from '@/server/homeClientCertificateFiles';
import { prepareHomeCertificateTrial } from '@/utils/proxy/resolveHomeTransportForUrl';
import { logger } from '@/ui/logger';

import {
  argvValue,
  defaultNameFromUrl,
  defaultWebappUrlFromServerUrl,
  isInteractiveTerminal,
  normalizeUrlOrThrow,
  parseYesNoWithDefault,
  promptInput,
  runCliAction,
} from './commandUtilities';
import { wantsJson, printJsonEnvelope } from '@/cli/output/jsonEnvelope';
import { tailscaleServeHttpsUrlForInternalServerUrl } from '@/integrations/tailscale/tailscaleServe';
import { fetchServerAdvertisedUrls } from '@/server/serverCapabilities';
import {
  isLocalishServerUrl,
  isLoopbackHttpServerUrl,
} from '@/server/serverUrlClassification';
import { createServerAddressComparableKey } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';
import {
  completeServerSelectionMutation,
  readServerSelectionBackgroundServiceFollowUp,
  type ServerSelectionMutationMode,
} from '../backgroundServiceFollowUp.js';
import { ACCENT_HEX, cmd, definitionList, fail, neutral, ok, sectionTitle } from '@happier-dev/cli-common/output';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

export type ServerSubcommandOptions = Readonly<{
  selectionMutationMode?: ServerSelectionMutationMode;
  explicitServerSelection?: EphemeralResolvedServerSelection;
}>;

export async function runServerSubcommand(
  subcommand: string,
  args: string[],
  options: ServerSubcommandOptions = {},
): Promise<boolean> {
  switch (subcommand) {
    case 'list':
      await cmdList(args.slice(1));
      return true;
    case 'status':
    case 'current':
      await cmdCurrent(args.slice(1));
      return true;
    case 'add':
      await cmdAdd(args.slice(1), options);
      return true;
    case 'use':
      await cmdUse(args.slice(1), options);
      return true;
    case 'remove':
      await cmdRemove(args.slice(1), options);
      return true;
    case 'test':
      await cmdTest(args.slice(1), options.explicitServerSelection);
      return true;
    case 'set':
      await cmdSet(args.slice(1), options);
      return true;
    default:
      return false;
  }
}

type ServerProfileSummary = Readonly<{
  id: string;
  name: string;
  serverUrl: string;
  comparableKey: string;
  localServerUrl?: string;
  webappUrl: string;
  lastUsedAt?: number;
  /** The Home identity recorded for this profile; profiles may share one endpoint (RV-11). */
  homeServerIdentityId?: string;
}>;

function assertNoUnknownServerFlags(params: Readonly<{
  args: readonly string[];
  commandName: 'add' | 'set';
  valueFlags: readonly string[];
  booleanFlags: readonly string[];
}>): void {
  const valueFlags = new Set(params.valueFlags);
  const booleanFlags = new Set(params.booleanFlags);
  const unknown: string[] = [];

  for (let index = 0; index < params.args.length; index += 1) {
    const current = String(params.args[index] ?? '').trim();
    if (!current) continue;
    if (!current.startsWith('-')) {
      unknown.push(current);
      continue;
    }

    const flagName = current.includes('=') ? current.slice(0, current.indexOf('=')) : current;
    if (booleanFlags.has(flagName)) {
      continue;
    }
    if (valueFlags.has(flagName)) {
      if (flagName === current) {
        index += 1;
      }
      continue;
    }
    unknown.push(current);
  }

  if (unknown.length > 0) {
    throw new Error(`Unknown server ${params.commandName} arguments: ${unknown.join(' ')}`);
  }
}

function safeComparableKey(serverUrlRaw: unknown): string {
  const serverUrl = String(serverUrlRaw ?? '');
  try {
    return createServerAddressComparableKey(serverUrl);
  } catch {
    return serverUrl;
  }
}

function summarizeProfile(p: any): ServerProfileSummary {
  const out: ServerProfileSummary = {
    id: String(p.id ?? ''),
    name: String(p.name ?? ''),
    serverUrl: String(p.serverUrl ?? ''),
    comparableKey: safeComparableKey(p.serverUrl),
    ...(typeof (p as any).localServerUrl === 'string' && String((p as any).localServerUrl).trim()
      ? { localServerUrl: String((p as any).localServerUrl).trim() }
      : {}),
    webappUrl: String(p.webappUrl ?? ''),
    ...(typeof p.lastUsedAt === 'number' ? { lastUsedAt: p.lastUsedAt } : {}),
    ...(typeof p.homeConnectionDescriptor?.homeServerIdentityId === 'string'
      ? { homeServerIdentityId: p.homeConnectionDescriptor.homeServerIdentityId }
      : {}),
  };
  return out;
}

function shouldAutoInferPublicServerUrl(): boolean {
  const raw = String(process.env.HAPPIER_TAILSCALE_AUTO_PUBLIC_URL ?? '').trim().toLowerCase();
  if (!raw) return true;
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

function relayProbeFailureDetailLines(result: Extract<ProbeServerVersionResult, { ok: false }>): readonly string[] {
  return [
    `  url: ${result.url}`,
    ...(result.status ? [`  status: ${result.status}`] : []),
    `  error: ${result.error}`,
  ];
}

async function assertRelayUrlAnswersBeforePersisting(params: Readonly<{
  probeUrl: string;
  interactive: boolean;
  assumeYes: boolean;
  fetchImpl?: typeof fetch;
  certificateOrigin?: string;
}>): Promise<void> {
  const result = await probeServerVersion(params.probeUrl, params.fetchImpl);
  if (result.ok) return;
  if (result.unavailable && params.assumeYes) {
    if (params.certificateOrigin) noteUncheckedHomeCertificate(params.certificateOrigin);
    return;
  }

  const headline = `No Happier Home answered at ${params.probeUrl}.`;
  const detailLines = [
    ...relayProbeFailureDetailLines(result),
    ...(!params.fetchImpl && result.status === 400 && params.probeUrl.startsWith('https:')
      ? ['  If this Home requires a client certificate, add --client-certificate <pem> --client-key <pem>.'] : []),
  ];
  if (params.fetchImpl && !result.unavailable) {
    throw relayUnreachableError([headline, ...detailLines, '  The Home certificate binding was not saved.'].join('\n'));
  }
  if (!params.interactive) {
    throw relayUnreachableError([
      headline,
      ...detailLines,
      '  Nothing was saved. Check the URL, or pass --yes to save it anyway.',
    ].join('\n'));
  }

  console.log(chalk.yellow(headline));
  for (const line of detailLines) console.log(chalk.gray(line));
}

/** On stderr, so a JSON result on stdout stays one document. */
function noteUncheckedHomeCertificate(origin: string): void {
  console.error(chalk.yellow(`The certificate and key files are saved for ${origin} without a check because the Home didn't answer.`));
}

function relayUnreachableError(message: string): Error {
  const error: Error & { code?: string } = new Error(message);
  error.code = 'server_unreachable';
  return error;
}

function resolveTailscaleServeStatusTimeoutMs(): number {
  const raw = Number.parseInt(String(process.env.HAPPIER_TAILSCALE_SERVE_STATUS_TIMEOUT_MS ?? ''), 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 750;
}

async function cmdList(args: string[]): Promise<void> {
  const active = await getActiveServerProfile({ required: false });
  const profiles = await listServerProfiles();
  if (wantsJson(args)) {
    await printJsonEnvelope({
      ok: true,
      kind: 'server_list',
      data: {
        activeServerId: active?.id ?? null,
        profiles: profiles.map(summarizeProfile),
      },
    });
    return;
  }
  if (profiles.length === 0) {
    console.log(neutral(await describeNoActiveHome()));
    return;
  }

  for (const p of profiles.sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0))) {
    // The active profile is pointed at the way the setup chooser points at its selection.
    const isActive = p.id === active?.id;
    const marker = isActive ? chalk.hex(ACCENT_HEX)('›') : ' ';
    console.log(`${marker} ${chalk.bold(p.name)} ${chalk.gray(`(${p.id})${isActive ? ' · active' : ''}`)}`);
    console.log(definitionList([
      { label: 'Relay', value: p.serverUrl },
      ...(p.localServerUrl && p.localServerUrl !== p.serverUrl ? [{ label: 'Local', value: p.localServerUrl }] : []),
      { label: 'Web app', value: p.webappUrl },
    ], { indent: '    ' }));
  }
}

async function cmdCurrent(args: string[]): Promise<void> {
  const active = await getActiveServerProfile({ required: false });
  if (wantsJson(args)) {
    await printJsonEnvelope({
      ok: true,
      kind: 'server_current',
      data: { active: active ? summarizeProfile(active) : null },
    });
    return;
  }
  if (!active) {
    console.log(neutral(await describeNoActiveHome()));
    return;
  }
  console.log(sectionTitle('Active relay profile'));
  console.log(definitionList([
    { label: 'Name', value: active.name },
    { label: 'ID', value: active.id },
    { label: 'Relay', value: active.serverUrl },
    ...(active.localServerUrl && active.localServerUrl !== active.serverUrl ? [{ label: 'Local', value: active.localServerUrl }] : []),
    { label: 'Web app', value: active.webappUrl },
  ]));
}

async function cmdAdd(args: string[], options: ServerSubcommandOptions): Promise<void> {
  assertNoUnknownServerFlags({
    args,
    commandName: 'add',
    valueFlags: ['--name', '--server-url', '--local-server-url', '--public-server-url', '--webapp-url', '--client-certificate', '--client-key'],
    booleanFlags: ['--use', '--no-use', '--start-daemon', '--install-service', '--json', '--yes'],
  });
  const json = wantsJson(args);
  const interactiveOutput = isInteractiveTerminal() && !json;
  let name = argvValue(args, '--name');
  let serverUrlRaw = argvValue(args, '--server-url');
  let localServerUrlRaw = argvValue(args, '--local-server-url');
  let publicServerUrlRaw = argvValue(args, '--public-server-url');
  let webappUrlRaw = argvValue(args, '--webapp-url');
  const hasUse = args.includes('--use');
  const hasNoUse = args.includes('--no-use');
  let shouldUse = hasUse;
  let startDaemon = args.includes('--start-daemon');
  let installService = args.includes('--install-service');
  const assumeYes = args.includes('--yes');
  const canPrompt = interactiveOutput && !(assumeYes && name && serverUrlRaw);

  if (json && (startDaemon || installService)) {
    const err: any = new Error('Unsupported in --json mode: --start-daemon/--install-service');
    err.code = 'unsupported';
    throw err;
  }

  if (hasUse && hasNoUse) {
    throw new Error('Cannot combine --use and --no-use');
  }

  if (!canPrompt) {
    if (!name || !serverUrlRaw) {
      throw new Error(
        [
          `Non-interactive mode: missing required arguments for \`${readCliToolName()} server add\`.`,
          'Provide: --name <name> --server-url <home-url> [--local-server-url <url>] [--webapp-url <url>] [--use].',
          'Optional actions: --start-daemon, --install-service.',
        ].join(' '),
      );
    }
  } else {
    if (!serverUrlRaw) {
      serverUrlRaw = (await promptInput('Home address (https://...): ')).trim();
    }

    const serverUrlForDefaults = parseApplicationUrl(serverUrlRaw);
    if (!name) {
      const defaultName = defaultNameFromUrl(serverUrlForDefaults);
      const answer = await promptInput(`Name for this Home [${defaultName}]: `);
      name = answer.trim() || defaultName;
    }
    if (!hasUse && !hasNoUse) {
      const answer = await promptInput('Use this Home as the active one now? [Y/n]: ');
      shouldUse = parseYesNoWithDefault(answer, true);
    } else if (hasNoUse) {
      shouldUse = false;
    }
  }

  if (!name) throw new Error('Missing --name');
  // Compatibility: legacy `--public-server-url` (canonical) + legacy `--server-url` (local).
  if (publicServerUrlRaw) {
    if (serverUrlRaw && !localServerUrlRaw) {
      localServerUrlRaw = serverUrlRaw;
      serverUrlRaw = publicServerUrlRaw;
    } else if (!serverUrlRaw) {
      serverUrlRaw = publicServerUrlRaw;
    }
  }

  let serverUrl = parseApplicationUrl(serverUrlRaw);
  let localServerUrl = localServerUrlRaw ? parseApplicationUrl(localServerUrlRaw) : '';

  if (!publicServerUrlRaw && shouldAutoInferPublicServerUrl() && isLoopbackHttpServerUrl(serverUrl) && !localServerUrl) {
    const inferred = await tailscaleServeHttpsUrlForInternalServerUrl({
      internalServerUrl: serverUrl,
      timeoutMs: resolveTailscaleServeStatusTimeoutMs(),
      env: process.env,
    });
    if (inferred) {
      localServerUrl = serverUrl;
      serverUrl = inferred;
    }
  }

  const clientCertificate = prepareHomeClientCertificateFiles(
    localServerUrl || serverUrl,
    args.some(arg => arg === '--client-certificate' || arg.startsWith('--client-certificate=')) ? argvValue(args, '--client-certificate') : undefined,
    args.some(arg => arg === '--client-key' || arg.startsWith('--client-key=')) ? argvValue(args, '--client-key') : undefined,
  );
  const discoveryUrl = localServerUrl || serverUrl;
  const trial = await prepareHomeCertificateTrial(discoveryUrl, clientCertificate);
  const requiresCertificate = Boolean(trial);
  let keepServerUrl = false;

  try {
    let verifiedCertificateTrial = false;
    try {
      const advertised = await fetchServerAdvertisedUrls({ apiServerUrl: discoveryUrl, timeoutMs: 1500, fetchImpl: trial?.fetch });
      verifiedCertificateTrial = Boolean(trial && advertised);
      const advertisedCanonical = advertised?.canonicalServerUrl ?? null;
      const advertisedWebappUrl = advertised?.webappUrl ?? null;

      if (advertisedCanonical && advertisedCanonical !== serverUrl
        && HomeApplicationOriginV1Schema.safeParse(advertisedCanonical).success
        && !isHomeApplicationTransportDowngrade(serverUrl, advertisedCanonical)) {
        const shouldAdopt = canPrompt
          ? parseYesNoWithDefault(await promptInput(`Server reports canonical URL ${advertisedCanonical}. Use it? [Y/n]: `), true)
          : (!localServerUrl && !requiresCertificate && isLocalishServerUrl(serverUrl));

        if (shouldAdopt) {
          if (!localServerUrl && (requiresCertificate || isLocalishServerUrl(serverUrl))) {
            localServerUrl = serverUrl;
          }
          serverUrl = advertisedCanonical;
        } else if (!localServerUrl && readHomeHttpsOrigin(serverUrl)) {
          keepServerUrl = true;
        }
      }

      if (!webappUrlRaw && advertisedWebappUrl) {
        webappUrlRaw = advertisedWebappUrl;
      }
    } catch {
      // Best-effort discovery when adding a profile.
    }

    const probeUrl = localServerUrl || serverUrl;
    if (trial || !assumeYes) {
      if (!verifiedCertificateTrial || probeUrl !== discoveryUrl) {
        await assertRelayUrlAnswersBeforePersisting({
          probeUrl, interactive: canPrompt, assumeYes, fetchImpl: trial?.fetch, certificateOrigin: clientCertificate?.origin,
        });
      }
    } else if (interactiveOutput) {
      console.log(chalk.gray('Saving the Home without checking whether it answers (--yes).'));
    }
  } finally {
    await trial?.close().catch(() => logger.warn('Failed to release the Home connection trial.'));
  }
  const webappUrl = webappUrlRaw
    ? normalizeUrlOrThrow(webappUrlRaw, '--webapp-url')
    : defaultWebappUrlFromServerUrl(serverUrl);

  warnAboutPrivateHomeHttp(localServerUrl || serverUrl);
  const previous = json && shouldUse ? await getActiveServerProfile({ required: false }) : null;
  const created = await addServerProfile({
    name, serverUrl, keepServerUrl, ...(localServerUrl ? { localServerUrl } : {}), webappUrl, use: shouldUse, clientCertificate,
  });
  if (shouldUse) reloadConfiguration();

  if (json) {
    const active = shouldUse ? created : await getActiveServerProfile({ required: false });
    await printJsonEnvelope({
      ok: true,
      kind: 'server_add',
      data: {
        created: summarizeProfile(created), active: active ? summarizeProfile(active) : null, used: shouldUse,
        ...(shouldUse ? await readJsonSelectionFollowUp(options, previous, active) : {}),
      },
    });
    return;
  }

  console.log(ok(`Saved Home: ${created.name} (${created.id})`));
  if (isLocalishServerUrl(created.serverUrl)) {
    const reach = isLoopbackHttpServerUrl(created.serverUrl) ? 'Only this computer' : 'Only devices on this network';
    console.log(chalk.gray(`  ${reach} can reach ${created.serverUrl}, so other devices can't open this Home there.`));
  }
  const prefix = `${readCliToolName()} --server ${created.id}`;
  if (shouldUse) {
    console.log(chalk.gray(`  Active Home is now: ${created.serverUrl}`));
    if (created.localServerUrl && created.localServerUrl !== created.serverUrl) {
      console.log(chalk.gray(`  Local API URL: ${created.localServerUrl}`));
    }
  }

  if (!canPrompt || shouldUse) {
    console.log('');
    console.log(sectionTitle('Next steps (optional)'));
    console.log(definitionList([
      { label: 'Start daemon', value: cmd(`${prefix} daemon start`) },
      { label: 'Enable automatic startup', value: cmd(`${prefix} service install`) },
    ], { indent: '  ' }));
  }

  if (installService) {
    await runCliAction(['--server', created.id, 'daemon', 'service', 'install']);
  }
  if (startDaemon && !installService) {
    await runCliAction(['--server', created.id, 'daemon', 'start']);
  }
  if (shouldUse && !installService && !startDaemon) {
    await completeServerSelectionMutation({
      mode: options.selectionMutationMode ?? 'standalone',
      interactive: canPrompt,
      targetServerUrl: created.serverUrl,
    });
  }
}

/**
 * A `--json` caller that just changed the selection cannot be prompted, so it is told the
 * background-service follow-up instead of silently skipping it (absent when nothing is due).
 */
async function readJsonSelectionFollowUp(
  options: ServerSubcommandOptions,
  previous: ServerProfile | null,
  active: ServerProfile | null,
) {
  if ((options.selectionMutationMode ?? 'standalone') !== 'standalone' || !active) return {};
  if (previous?.id === active.id && previous.serverUrl === active.serverUrl
    && resolveServerProfileApiUrl(previous) === resolveServerProfileApiUrl(active)) return {};
  const backgroundService = await readServerSelectionBackgroundServiceFollowUp();
  return backgroundService ? { backgroundService } : {};
}

async function cmdUse(args: string[], options: ServerSubcommandOptions): Promise<void> {
  const json = wantsJson(args);
  const identifier = String(args[0] ?? '').trim();
  if (!identifier) throw new Error('Missing relay profile id/name');
  const previous = json ? await getActiveServerProfile({ required: false }) : null;
  const active = await useServerProfile(identifier);
  reloadConfiguration();
  if (json) {
    await printJsonEnvelope({
      ok: true,
      kind: 'server_use',
      data: { active: summarizeProfile(active), ...await readJsonSelectionFollowUp(options, previous, active) },
    });
    return;
  }
  console.log(ok(`Active relay: ${active.name} (${active.id})`));
  console.log(chalk.gray(`  ${active.serverUrl}`));

  await completeServerSelectionMutation({
    mode: options.selectionMutationMode ?? 'standalone',
    interactive: isInteractiveTerminal(),
    targetServerUrl: active.serverUrl,
  });
}

async function cmdRemove(args: string[], options: ServerSubcommandOptions): Promise<void> {
  const json = wantsJson(args);
  const identifier = String(args.find(arg => !arg.startsWith('-')) ?? '').trim();
  if (!identifier) throw new Error('Missing Home id or name');
  // Before anything stops: the removal deletes the entry's sign-in with it.
  const { confirmSignInRemoval } = await import('../auth/confirmSignInRemoval');
  if (!await confirmSignInRemoval({
    serverIds: [(await getServerProfile(identifier)).id],
    yes: args.includes('--yes'),
    json,
    question: 'Remove this Home and delete the recovery key from this computer?',
  })) return;
  const wasActive = await getActiveServerProfile({ required: false });
  const out = await removeServerProfile(identifier);
  reloadConfiguration();
  if (json) {
    await printJsonEnvelope({
      ok: true,
      kind: 'server_remove',
      data: {
        removed: summarizeProfile(out.removed), active: out.active && summarizeProfile(out.active),
        ...await readJsonSelectionFollowUp(options, wasActive, out.active),
      },
    });
    return;
  }
  console.log(ok(`Removed Home: ${out.removed.name} (${out.removed.id})`));
  if (out.daemonStopped) {
    console.log(chalk.gray(`  Stopped the background service for ${out.removed.name}. Running Sessions keep running.`));
  }
  console.log(chalk.gray(out.active ? `  Active Home: ${out.active.name} (${out.active.id})` : `  ${await describeNoActiveHome()}`));
  if (out.signInRemoved) {
    console.log(chalk.gray('  The sign-in on this computer was removed too. To end it at the Home as well, sign this computer out in the Happier App for that Home: Settings → Account → Devices.'));
  }
  // A service that follows the active Home stays stopped until it is started for the next one.
  if (out.daemonStopped && out.active && wasActive?.id === out.removed.id) {
    await completeServerSelectionMutation({ mode: 'standalone', interactive: false, targetServerUrl: out.active.serverUrl });
  }
}

async function cmdTest(args: string[], selection?: EphemeralResolvedServerSelection): Promise<void> {
  const json = wantsJson(args);
  const nonFlagArgs = args.filter((a) => !String(a).startsWith('-'));
  const identifier = String(nonFlagArgs[0] ?? '').trim();
  const selectedProfileId = selection?.homeTarget.profileId;
  const saved = identifier ? await readSavedServerProfileCertificateTarget(identifier) : undefined;
  const target = saved ?? (selectedProfileId ? await getServerProfile(selectedProfileId) : selection ?? await getActiveServerProfile());
  const url = parseApplicationUrl(saved?.serverUrl
    ?? resolveServerProfileApiUrl(target, 'homeTarget' in target ? target.homeTarget : undefined));
  const trial = await prepareHomeCertificateTrial(url, 'clientCertificate' in target ? target.clientCertificate : undefined, { savedFiles: true });
  const result = await probeServerVersion(url, trial?.fetch).finally(() =>
    trial?.close().catch(() => logger.warn('Failed to release the Home connection trial.')),
  );
  if (json) {
    await printJsonEnvelope(
      {
        ok: true,
        kind: 'server_test',
        data: result,
      },
      { exitCode: result.ok ? 0 : 1 },
    );
    return;
  }
  if (!result.ok) {
    console.error(fail(`Relay test failed: ${url}`));
    console.error(chalk.gray(`  url: ${result.url}`));
    if (result.status) console.error(chalk.gray(`  status: ${result.status}`));
    console.error(chalk.gray(`  error: ${result.error}`));
    process.exit(1);
  }
  console.log(ok(`Relay reachable: ${url}`));
  console.log(definitionList([
    { label: 'URL', value: result.url },
    ...(result.version ? [{ label: 'Version', value: result.version }] : []),
  ], { indent: '  ' }));
}

async function cmdSet(args: string[], options: ServerSubcommandOptions): Promise<void> {
  const certificateFlags = ['--client-certificate', '--client-key'] as const;
  const hasCertificateFlags = args.some(arg => certificateFlags.some(flag => arg === flag || arg.startsWith(`${flag}=`)));
  const removeCertificate = args.includes('--remove-client-certificate');
  if (hasCertificateFlags || removeCertificate) {
    assertNoUnknownServerFlags({
      args, commandName: 'set', valueFlags: ['--server-id', ...certificateFlags],
      booleanFlags: ['--json', '--remove-client-certificate'],
    });
    const serverId = argvValue(args, '--server-id');
    if (!serverId || (hasCertificateFlags && removeCertificate)) {
      throw Object.assign(new Error('Choose a saved profile and either configure or remove its certificate.'), { code: 'invalid_arguments' });
    }
    const { profile: chosen, homeUnavailable } = await setServerProfileClientCertificate({
      serverId,
      credential: removeCertificate ? null : {
        certificatePath: argvValue(args, '--client-certificate'), keyPath: argvValue(args, '--client-key'),
      },
    });
    if (homeUnavailable && chosen.clientCertificate) noteUncheckedHomeCertificate(chosen.clientCertificate.origin);
    reloadConfiguration();
    if (wantsJson(args)) {
      const active = await getActiveServerProfile({ required: false });
      await printJsonEnvelope({
        ok: true, kind: 'server_set',
        data: { profile: summarizeProfile(chosen), active: active ? summarizeProfile(active) : null, used: false },
      });
    } else {
      console.log(ok(removeCertificate ? `Removed the client certificate for ${chosen.name}.` : `Configured the client certificate for ${chosen.name}.`));
    }
    return;
  }
  assertNoUnknownServerFlags({
    args,
    commandName: 'set',
    valueFlags: ['--server-id', '--server-url', '--local-server-url', '--public-server-url', '--webapp-url', '--home-identity-record'],
    booleanFlags: ['--json', '--no-use'],
  });
  const json = wantsJson(args);
  // `--no-use` records the relay profile without selecting it, so a caller that targets this
  // relay explicitly (`--server <id>`) never switches the terminal's active relay.
  const shouldUse = !args.includes('--no-use');
  const serverId = argvValue(args, '--server-id');
  // Internal Stack flag: a shared-database Stack server's own Home identity record.
  const homeIdentityRecordPath = argvValue(args, '--home-identity-record');
  const hasExplicitLocalServerUrl = args.some((arg) => arg === '--local-server-url' || arg.startsWith('--local-server-url='));
  let serverUrlRaw = argvValue(args, '--server-url');
  let localServerUrlRaw = argvValue(args, '--local-server-url');
  const publicServerUrlRaw = argvValue(args, '--public-server-url');
  let webappUrlRaw = argvValue(args, '--webapp-url');

  // Compatibility: legacy `--public-server-url` (canonical) + legacy `--server-url` (local).
  if (publicServerUrlRaw) {
    if (serverUrlRaw && !localServerUrlRaw) {
      localServerUrlRaw = serverUrlRaw;
      serverUrlRaw = publicServerUrlRaw;
    } else if (!serverUrlRaw) {
      serverUrlRaw = publicServerUrlRaw;
    }
  }

  let serverUrl = parseApplicationUrl(serverUrlRaw);
  let localServerUrl = localServerUrlRaw ? parseApplicationUrl(localServerUrlRaw) : '';

  if (!serverId && !publicServerUrlRaw && shouldAutoInferPublicServerUrl() && isLoopbackHttpServerUrl(serverUrl) && !localServerUrl) {
    const inferred = await tailscaleServeHttpsUrlForInternalServerUrl({
      internalServerUrl: serverUrl,
      timeoutMs: resolveTailscaleServeStatusTimeoutMs(),
      env: process.env,
    });
    if (inferred) {
      localServerUrl = serverUrl;
      serverUrl = inferred;
    }
  }

  let keepServerUrl = false;
  // Best-effort: ask the server what its canonical/share URL is.
  if (!serverId) {
    try {
      const advertised = await fetchServerAdvertisedUrls({ apiServerUrl: localServerUrl || serverUrl, timeoutMs: 1500 });
      const advertisedCanonical = advertised?.canonicalServerUrl ?? null;
      const advertisedWebappUrl = advertised?.webappUrl ?? null;

      if (advertisedCanonical && advertisedCanonical !== serverUrl
        && HomeApplicationOriginV1Schema.safeParse(advertisedCanonical).success
        && !isHomeApplicationTransportDowngrade(serverUrl, advertisedCanonical)) {
        // cmdSet is always non-interactive today; adopt only when the current serverUrl is unshareable or insecure.
        if (!localServerUrl && isLocalishServerUrl(serverUrl)) {
          localServerUrl = serverUrl;
          serverUrl = advertisedCanonical;
        } else if (!localServerUrl && readHomeHttpsOrigin(serverUrl)) {
          keepServerUrl = true;
        }
      }

      if (!webappUrlRaw && advertisedWebappUrl) {
        // Only override when not explicitly set.
        // When it is set, callers may be pointing at a custom webapp origin.
        // (A future version can prompt here in interactive mode.)
        webappUrlRaw = advertisedWebappUrl;
      }
    } catch {
      // best-effort
    }
  }
  const webappUrl = webappUrlRaw
    ? normalizeUrlOrThrow(webappUrlRaw, '--webapp-url')
    : defaultWebappUrlFromServerUrl(serverUrl);
  const previous = json && shouldUse ? await getActiveServerProfile({ required: false }) : null;
  const created = serverId
    ? await setServerProfileEndpointsById({
        id: serverId,
        serverUrl,
        ...(hasExplicitLocalServerUrl ? { localServerUrl } : {}),
        webappUrl,
        use: shouldUse,
        ...(homeIdentityRecordPath ? { homeIdentityRecordPath } : {}),
      })
    : await upsertServerProfileByUrl({
        name: 'custom', serverUrl, keepServerUrl, ...(localServerUrl ? { localServerUrl } : {}), webappUrl, use: shouldUse,
      });
  if (!shouldUse) {
    const active = await getActiveServerProfile({ required: false });
    if (json) {
      await printJsonEnvelope({
        ok: true,
        kind: 'server_set',
        data: { profile: summarizeProfile(created), active: active ? summarizeProfile(active) : null, used: false },
      });
      return;
    }
    console.log(chalk.green(`✓ Saved relay profile: ${created.name} (${created.id})`));
    console.log(chalk.gray(`  ${created.serverUrl}`));
    if (active) console.log(chalk.gray(`  Active relay is still: ${active.name} (${active.id})`));
    return;
  }
  reloadConfiguration();
  if (json) {
    await printJsonEnvelope({
      ok: true,
      kind: 'server_set',
      data: { profile: summarizeProfile(created), active: summarizeProfile(created), used: true, ...await readJsonSelectionFollowUp(options, previous, created) },
    });
    return;
  }
  console.log(ok(`Active relay: ${created.name} (${created.id})`));
  console.log(chalk.gray(`  ${created.serverUrl}`));

  await completeServerSelectionMutation({
    mode: options.selectionMutationMode ?? 'standalone',
    interactive: isInteractiveTerminal(),
    targetServerUrl: created.serverUrl,
  });
}
