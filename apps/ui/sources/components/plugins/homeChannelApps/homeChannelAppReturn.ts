import { SLACK_APP_WEBHOOK_CONTRIBUTION_V1, SLACK_HOME_APP_INSTALLATION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';

/** What the provider's approval came back with, on its way from the return address to the page that finishes it. */
export type HomeChannelAppReturn = Readonly<{ pluginId: string }
    & ({ installation: string } | { error: string })>;

let returned: HomeChannelAppReturn | null = null;
const listeners = new Set<() => void>();

/** One-shot and process-local: the approval is never stored, and only the Account that asked can finish it. */
export function recordHomeChannelAppReturn(value: HomeChannelAppReturn | null): void {
    returned = value;
    for (const listener of [...listeners]) listener();
}

export function readHomeChannelAppReturn(): HomeChannelAppReturn | null {
    return returned;
}

export function subscribeHomeChannelAppReturn(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** The provider of the return address, and the name its approval's start is kept under. */
export const SLACK_RETURN_PROVIDER = 'slack';
/** Where the approval is finished when this browser doesn't know which page started it. */
export const HOME_CHANNEL_APPS_PAGE_HREF = '/settings/plugins/happier.channels/connections';
export const HOME_CHANNEL_APP_RETURN_PARAM = SLACK_HOME_APP_INSTALLATION_V1.returnParam;

/** Reads the return address of a Home channel app's approval; null when it is another kind of return. */
export function readHomeChannelAppReturnParams(
    provider: string, installation: string | null, error: string | null,
): HomeChannelAppReturn | null {
    if (provider !== SLACK_RETURN_PROVIDER) return null;
    const { pluginId } = SLACK_APP_WEBHOOK_CONTRIBUTION_V1;
    return installation && !error ? { pluginId, installation } : { pluginId, error: error || 'installation_conflict' };
}
