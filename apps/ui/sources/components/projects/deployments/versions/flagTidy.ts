import type { DeploymentChangeView, DeploymentVersionView } from './deploymentVersionViews';
import { versionTestHolds } from './versionWords';

const DAY_MS = 86_400_000;
/** One version for everybody for this long: the code around it can go. */
export const SETTLED_DAYS = 30;
/** Nobody changed what visitors get for this long: is the flag still needed? */
export const UNTOUCHED_DAYS = 90;

export type FlagTidy = 'removable' | 'unchanged';

const publishedAt = (version: DeploymentVersionView) => version.publishedAtMs ?? version.changedAtMs;

/** When what visitors get was last changed, in whichever Environment that was. */
export function flagPublishedAt(change: Pick<DeploymentChangeView, 'environments'>): number {
    return Math.max(...change.environments.map(publishedAt));
}

/** Whole days since then. */
export function flagQuietDays(change: Pick<DeploymentChangeView, 'environments'>, nowMs: number): number {
    return Math.max(0, Math.floor((nowMs - flagPublishedAt(change)) / DAY_MS));
}

/** The Environments that keep this flag out of the tidy piles. */
export function flagKeptEnvironments({ environments }: Pick<DeploymentChangeView, 'environments'>) {
    return environments.filter(version => version.keptOnPurpose);
}

/**
 * Which pile a flag is in. It only sorts: nothing changes or leaves because of it.
 * `complete` says that every Environment was read; without that, or before an app was ever seen asking, nothing is suggested.
 */
export function flagTidy({ environments }: Pick<DeploymentChangeView, 'environments'>, nowMs: number, complete: boolean): FlagTidy | null {
    if (!complete || environments.length === 0) return null;
    if (flagKeptEnvironments({ environments }).length > 0) return null;
    if (environments.some((version) => versionTestHolds(version) || version.lastAskedOnDay === null || version.publishedAtMs === null)) return null;
    const quietDays = flagQuietDays({ environments }, nowMs);
    if (quietDays < SETTLED_DAYS) return null;
    const one = environments[0]!.oneVersionId;
    const settled = one !== null && environments.every((version) => version.oneVersionId === one);
    return settled ? 'removable' : quietDays >= UNTOUCHED_DAYS ? 'unchanged' : null;
}
