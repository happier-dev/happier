import { AccountDirectoryCapabilitiesSchema } from '@happier-dev/protocol/features/payload/capabilities/accountDirectoryCapabilities';
import { resolveHappyHomeDirFromEnvironment } from '@happier-dev/cli-common/agents';

import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';

import { fetchExactCliAccountServiceFeatures } from './cliAccountServiceFeatures';
import {
  createCliAccountServiceSessionOwner,
  matchesCliAccountServiceAuthority,
  type CliAccountServiceSelectionAuthority,
} from './cliAccountServiceSession';

export type CliSelectedAccountServicePresentation = Readonly<{
  displayName: string | null;
  selection: CliAccountServiceSelectionAuthority;
  refusal?: HomeClientCertificateUnavailableError;
}>;

/** Returns the saved selection and a display name only when its current identity and role verify. */
export async function resolveCliSelectedAccountServicePresentation(input: Readonly<{
  signal?: AbortSignal;
  timeoutMs?: number;
}> = {}): Promise<CliSelectedAccountServicePresentation | null> {
  let selection: CliAccountServiceSelectionAuthority | null = null;
  try {
    const session = createCliAccountServiceSessionOwner({
      happyHomeDir: resolveHappyHomeDirFromEnvironment(process.env),
    });
    selection = await session.readSelection();
    if (!selection) return null;
    const snapshot = await fetchExactCliAccountServiceFeatures({
      serverUrl: selection.endpoint,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    });
    if (snapshot.status !== 'ready') return { selection, displayName: null };
    const { accountDirectory, server, serverIdentity } = snapshot.features.capabilities;
    const directory = AccountDirectoryCapabilitiesSchema.safeParse(accountDirectory);
    if (!directory.success || !directory.data.homeDirectory || !matchesCliAccountServiceAuthority(selection, {
      endpoint: selection.endpoint,
      serverIdentityId: serverIdentity.serverIdentityId,
      canonicalServerUrl: server.canonicalServerUrl,
    })) {
      return { selection, displayName: null };
    }
    const displayName = snapshot.features.accountServicePresentation?.displayName.trim() || new URL(selection.endpoint).hostname;
    return { displayName, selection };
  } catch (error) {
    if (!selection) return null;
    return {
      selection,
      displayName: null,
      ...(error instanceof HomeClientCertificateUnavailableError ? { refusal: error } : {}),
    };
  }
}
