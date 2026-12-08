import { reloadConfiguration, configuration } from '@/configuration';
import { addServerProfile, getServerProfile, useServerProfile } from '@/server/serverProfiles';
import { deriveServerIdFromUrl } from '@/server/serverId';

function invalidSelectionArguments(message: string) {
  return Object.assign(new Error(message), { code: 'invalid_arguments' as const });
}

function takeFlagValue(args: string[], name: string): { value: string | null; rest: string[] } {
  const rest: string[] = [];
  let value: string | null = null;

  for (let i = 0; i < args.length; i += 1) {
    const a = String(args[i] ?? '');
    if (a === name) {
      const next = String(args[i + 1] ?? '');
      if (!next || next.startsWith('--')) {
        throw invalidSelectionArguments(`Missing value for ${name}`);
      }
      value = next;
      i += 1;
      continue;
    }
    if (a.startsWith(`${name}=`)) {
      const v = a.slice(`${name}=`.length);
      if (!v) throw invalidSelectionArguments(`Missing value for ${name}`);
      value = v;
      continue;
    }
    rest.push(a);
  }

  return { value, rest };
}

function takeFlagBool(args: string[], name: string): { present: boolean; rest: string[] } {
  const rest = args.filter((a) => a !== name);
  return { present: rest.length !== args.length, rest };
}

function normalizeUrlOrThrow(raw: string, label: string): string {
  const value = String(raw ?? '').trim();
  if (!value) throw new Error(`Missing ${label}`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Invalid ${label} protocol: ${url.protocol} (expected http/https)`);
  }
  return url.toString().replace(/\/+$/, '');
}

function deriveProfileNameFromServerUrl(serverUrl: string): string {
  const url = new URL(serverUrl);
  const host = url.hostname.toLowerCase();
  const port = url.port ? `-${url.port}` : '';
  return `${host}${port}`;
}

function deriveDefaultWebappUrl(serverUrl: string): string {
  if (serverUrl.replace(/\/+$/, '') === 'https://api.happier.dev') {
    return 'https://cloud.happier.dev';
  }
  return new URL(serverUrl).origin;
}

function takePrefixFlagValue(args: string[], name: string): { value: string | null; consumed: number } {
  const a0 = String(args[0] ?? '');
  if (a0 === name) {
    const next = String(args[1] ?? '');
    if (!next || next.startsWith('--')) {
      throw invalidSelectionArguments(`Missing value for ${name}`);
    }
    return { value: next, consumed: 2 };
  }
  if (a0.startsWith(`${name}=`)) {
    const v = a0.slice(`${name}=`.length);
    if (!v) throw invalidSelectionArguments(`Missing value for ${name}`);
    return { value: v, consumed: 1 };
  }
  return { value: null, consumed: 0 };
}

/**
 * Apply prefix-only server selection flags without persisting settings.
 *
 * Supported:
 * - --server <name-or-id>
 * - --server-url <url> [--webapp-url <url>] [--public-server-url <url>]
 *
 * Notes:
 * - Flags are consumed only from the start of the argv list.
 * - Selection is applied via env vars + reloadConfiguration(); settings.json is not modified.
 */
export async function applyEphemeralServerSelectionFromPrefixArgs(argsRaw: string[]): Promise<string[]> {
  const args = [...argsRaw];

  let server: string | null = null;
  let serverUrl: string | null = null;
  let webappUrl: string | null = null;
  let publicServerUrl: string | null = null;
  let localServerUrl: string | null = null;

  let i = 0;
  while (i < args.length) {
    const slice = args.slice(i);
    const serverFlag = takePrefixFlagValue(slice, '--server');
    if (serverFlag.consumed) {
      server = serverFlag.value;
      i += serverFlag.consumed;
      continue;
    }
    const serverUrlFlag = takePrefixFlagValue(slice, '--server-url');
    if (serverUrlFlag.consumed) {
      serverUrl = serverUrlFlag.value;
      i += serverUrlFlag.consumed;
      continue;
    }
    const webappUrlFlag = takePrefixFlagValue(slice, '--webapp-url');
    if (webappUrlFlag.consumed) {
      webappUrl = webappUrlFlag.value;
      i += webappUrlFlag.consumed;
      continue;
    }
    const localUrlFlag = takePrefixFlagValue(slice, '--local-server-url');
    if (localUrlFlag.consumed) {
      localServerUrl = localUrlFlag.value;
      i += localUrlFlag.consumed;
      continue;
    }
    const publicUrlFlag = takePrefixFlagValue(slice, '--public-server-url');
    if (publicUrlFlag.consumed) {
      publicServerUrl = publicUrlFlag.value;
      i += publicUrlFlag.consumed;
      continue;
    }
    break;
  }

  if (!server && !serverUrl && !webappUrl && !publicServerUrl && !localServerUrl) {
    return argsRaw;
  }

  if (server && serverUrl) {
    throw invalidSelectionArguments('Cannot use --server and --server-url together');
  }
  if (server && localServerUrl) {
    throw invalidSelectionArguments('Cannot use --server and --local-server-url together');
  }
  if (webappUrl && !serverUrl) {
    throw invalidSelectionArguments('Cannot use --webapp-url without --server-url');
  }

  // Compatibility: legacy `--public-server-url` (canonical) + legacy `--server-url` (local).
  if (publicServerUrl) {
    if (serverUrl && !localServerUrl) {
      localServerUrl = serverUrl;
      serverUrl = publicServerUrl;
    } else if (!serverUrl) {
      serverUrl = publicServerUrl;
    }
  }

  const applyEphemeralSelectionEnv = (params: Readonly<{
    serverUrl: string;
    webappUrl: string;
    localServerUrl?: string | null;
    activeServerId: string;
  }>) => {
    const canonical = normalizeUrlOrThrow(params.serverUrl, '--server-url');
    const local = params.localServerUrl ? normalizeUrlOrThrow(params.localServerUrl, '--local-server-url') : '';

    if (local && local !== canonical) {
      process.env.HAPPIER_PUBLIC_SERVER_URL = canonical;
      process.env.HAPPIER_LOCAL_SERVER_URL = local;
      process.env.HAPPIER_SERVER_URL = local;
    } else {
      delete process.env.HAPPIER_PUBLIC_SERVER_URL;
      delete process.env.HAPPIER_LOCAL_SERVER_URL;
      process.env.HAPPIER_SERVER_URL = canonical;
    }
    process.env.HAPPIER_WEBAPP_URL = normalizeUrlOrThrow(params.webappUrl, '--webapp-url');
    process.env.HAPPIER_ACTIVE_SERVER_ID = params.activeServerId;
  };

  if (server) {
    const profile = await getServerProfile(server);
    applyEphemeralSelectionEnv({
      serverUrl: profile.serverUrl,
      webappUrl: profile.webappUrl,
      localServerUrl: (profile as any).localServerUrl ?? null,
      activeServerId: profile.id,
    });
    reloadConfiguration();
    return args.slice(i);
  }

  if (serverUrl) {
    let normalizedWebappUrl: string | null = null;
    if (webappUrl) {
      normalizedWebappUrl = normalizeUrlOrThrow(webappUrl, '--webapp-url');
    } else {
      // Avoid noisy config warnings by defaulting to the server origin.
      normalizedWebappUrl = new URL(normalizeUrlOrThrow(serverUrl, '--server-url')).origin;
    }
    const normalizedServerUrl = normalizeUrlOrThrow(serverUrl, '--server-url');
    applyEphemeralSelectionEnv({
      serverUrl: normalizedServerUrl,
      webappUrl: normalizedWebappUrl,
      localServerUrl,
      activeServerId: deriveServerIdFromUrl(normalizedServerUrl),
    });
    reloadConfiguration();
    return args.slice(i);
  }

  throw invalidSelectionArguments('Cannot use --local-server-url without --server-url');
}

/**
 * Apply server selection flags and return remaining args (with flags removed).
 *
 * Supported:
 * - --server <name-or-id>
 * - --server-url <url> [--webapp-url <url>] [--persist|--no-persist]
 *
 * Side effects:
 * - May update persisted settings (when --server is used, or when --server-url is combined with --persist)
 * - May set env vars (when --no-persist is used, or when --server-url is used without --persist)
 * - Always reloads configuration if selection is applied
 */
export async function applyServerSelectionFromArgs(argsRaw: string[]): Promise<string[]> {
  let args = [...argsRaw];

  const server = takeFlagValue(args, '--server');
  args = server.rest;
  const serverUrl = takeFlagValue(args, '--server-url');
  args = serverUrl.rest;
  const localServerUrl = takeFlagValue(args, '--local-server-url');
  args = localServerUrl.rest;
  const publicServerUrl = takeFlagValue(args, '--public-server-url');
  args = publicServerUrl.rest;
  const webappUrl = takeFlagValue(args, '--webapp-url');
  args = webappUrl.rest;
  const persist = takeFlagBool(args, '--persist');
  args = persist.rest;
  const noPersist = takeFlagBool(args, '--no-persist');
  args = noPersist.rest;

  if (server.value && (serverUrl.value || publicServerUrl.value)) {
    throw invalidSelectionArguments('Cannot use --server and --server-url together');
  }

  if (server.value && localServerUrl.value) {
    throw invalidSelectionArguments('Cannot use --server and --local-server-url together');
  }

  const selectedServerUrl = publicServerUrl.value ?? serverUrl.value;
  const selectedLocalServerUrl = publicServerUrl.value
    ? (localServerUrl.value ?? serverUrl.value)
    : localServerUrl.value;

  if (webappUrl.value && !selectedServerUrl) {
    throw invalidSelectionArguments('Cannot use --webapp-url without --server-url');
  }
  if (selectedLocalServerUrl && !selectedServerUrl) {
    throw invalidSelectionArguments('Cannot use --local-server-url without --server-url');
  }

  if (persist.present && noPersist.present) {
    throw invalidSelectionArguments('Cannot use --persist and --no-persist together');
  }

  const shouldPersistProfileSelection = noPersist.present ? false : true;
  const shouldPersistServerUrlSelection = persist.present ? true : false;

  if (server.value) {
    if (!shouldPersistProfileSelection) {
      const profile = await getServerProfile(server.value);
      const local = (profile as any).localServerUrl ? String((profile as any).localServerUrl).trim() : '';
      if (local && local !== profile.serverUrl) {
        process.env.HAPPIER_PUBLIC_SERVER_URL = profile.serverUrl;
          process.env.HAPPIER_LOCAL_SERVER_URL = local;
          process.env.HAPPIER_SERVER_URL = local;
        } else {
        delete process.env.HAPPIER_PUBLIC_SERVER_URL;
        delete process.env.HAPPIER_LOCAL_SERVER_URL;
        process.env.HAPPIER_SERVER_URL = profile.serverUrl;
        }
        process.env.HAPPIER_WEBAPP_URL = profile.webappUrl;
        process.env.HAPPIER_ACTIVE_SERVER_ID = profile.id;
      } else {
      await useServerProfile(server.value);
    }
    reloadConfiguration();
    return args;
  }

  if (selectedServerUrl) {
    const normalizedServerUrl = normalizeUrlOrThrow(selectedServerUrl, publicServerUrl.value ? '--public-server-url' : '--server-url');
    const normalizedWebappUrl = webappUrl.value ? normalizeUrlOrThrow(webappUrl.value, '--webapp-url') : null;
    const normalizedLocalServerUrl = selectedLocalServerUrl
      ? normalizeUrlOrThrow(selectedLocalServerUrl, localServerUrl.value ? '--local-server-url' : '--server-url')
      : null;
    if (!shouldPersistServerUrlSelection) {
      if (normalizedLocalServerUrl && normalizedLocalServerUrl !== normalizedServerUrl) {
        process.env.HAPPIER_PUBLIC_SERVER_URL = normalizedServerUrl;
        process.env.HAPPIER_LOCAL_SERVER_URL = normalizedLocalServerUrl;
        process.env.HAPPIER_SERVER_URL = normalizedLocalServerUrl;
      } else {
        delete process.env.HAPPIER_PUBLIC_SERVER_URL;
        delete process.env.HAPPIER_LOCAL_SERVER_URL;
        process.env.HAPPIER_SERVER_URL = normalizedServerUrl;
      }
      process.env.HAPPIER_WEBAPP_URL = normalizedWebappUrl ?? deriveDefaultWebappUrl(normalizedServerUrl);
      process.env.HAPPIER_ACTIVE_SERVER_ID = deriveServerIdFromUrl(normalizedServerUrl);
      reloadConfiguration();
      return args;
    }

    const name = deriveProfileNameFromServerUrl(normalizedServerUrl);
    await addServerProfile({
      name,
      serverUrl: normalizedServerUrl,
      ...(normalizedLocalServerUrl && normalizedLocalServerUrl !== normalizedServerUrl ? { localServerUrl: normalizedLocalServerUrl } : {}),
      webappUrl: normalizedWebappUrl ?? deriveDefaultWebappUrl(normalizedServerUrl),
      use: true,
    });
    reloadConfiguration();
    return args;
  }

  return args;
}
