import type { SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import {
  admitTriageSourceDescriptorV1,
  type TriageConfigureSourceOfferV1,
} from '@happier-dev/triage-protocol/v1';
import { localizeTriageSourceDescriptorV1 } from '../detail/sourceSurface.js';
import { createTriageConfigureSourceOfferV1 } from '../../corpus/configuration/sourceSetupOffer.js';
import { readTargetedSourceContributionsV1 } from '../../corpus/configuration/accountDataSources.js';

/**
 * Where the shell sends a reader who has nothing configured.
 *
 * The unconfigured screen could always name the remedy — "connect a source in
 * Settings" — and could never perform it. Not because navigating to another
 * plugin's page is forbidden (`openSurface` admits a structured reference
 * naming any plugin, and the host's Surface Registry owns admission), but
 * because Triage had no way to NAME the page: the V1 descriptor declared a
 * source's purpose, its display name and its kinds, and nothing about the
 * Settings page every source already ships.
 *
 * `settingsPageId` closes that, and this is the one place the shell turns the
 * host's admitted-contribution snapshot into destinations. The plugin half of
 * each destination is the CONTRIBUTOR the host admitted, never a plugin id read
 * out of descriptor bytes — a source may nominate its own page and cannot
 * nominate anyone else's.
 */

export type { TriageConfigureSourceOfferV1 } from '@happier-dev/triage-protocol/v1';

const NONE: readonly TriageConfigureSourceOfferV1[] = Object.freeze([]);

/**
 * Every admitted V1 source that named a Settings page, in the order the host
 * published them.
 *
 * A source that named none is absent rather than defaulted: the alternative is
 * a control that navigates nowhere, which is the failure this exists to end
 * rather than to relocate. A descriptor this build cannot parse is absent for
 * the same reason.
 */
export function planTriageConfigureSourceOffersV1(
  targetedContributions: SurfaceContext['targetedContributions'],
  /**
   * `tasks`: only the sources that bring tasks, each named by its task kinds (the Tasks first run).
   * `subject`: only the sources that can read one kind of work, such as the pull request a page was opened for.
   */
  options: Readonly<{ tasks?: boolean; subject?: string; text?: Parameters<typeof localizeTriageSourceDescriptorV1>[1] }> = {},
): readonly TriageConfigureSourceOfferV1[] {
  const contributions = readTargetedSourceContributionsV1(targetedContributions);
  if (contributions.length === 0) return NONE;
  const offers: TriageConfigureSourceOfferV1[] = [];
  for (const contribution of contributions) {
    const admitted = admitTriageSourceDescriptorV1(contribution.descriptor);
    if (!admitted.ok || admitted.descriptor.accountDataInstance !== undefined) continue;
    const declared = options.text === undefined ? admitted.descriptor
      : localizeTriageSourceDescriptorV1(admitted.descriptor, options.text);
    const descriptor = { ...declared, kinds: declared.kinds.filter((kind) => (
      (options.tasks !== true || kind.task === true)
      && (options.subject === undefined || kind.workflowSubject === options.subject))) };
    if (descriptor.kinds.length === 0) continue;
    const offer = createTriageConfigureSourceOfferV1(contribution.contributor.pluginId, descriptor);
    if (offer !== undefined) offers.push(offer);
  }
  return Object.freeze(offers);
}

export type TriageSourceConnectionV1 = Readonly<{
  source: Readonly<{ pluginId: string; localId: string }>;
  /** The Connected Accounts purpose the source declares; it names the services a person can connect. */
  purpose: string;
  /** The source's own discovery, which turns an account into the drafts that can be added. */
  listInstances: Readonly<{ pluginId: string; localId: string }>;
}>;

/** What connecting one offered source needs, read from the contribution that offered it. */
export function readTriageSourceConnectionV1(
  targetedContributions: SurfaceContext['targetedContributions'],
  offer: TriageConfigureSourceOfferV1,
): TriageSourceConnectionV1 | null {
  for (const contribution of readTargetedSourceContributionsV1(targetedContributions)) {
    const { pluginId, contributionId } = contribution.contributor;
    if (pluginId !== offer.destination.pluginId) continue;
    const admitted = admitTriageSourceDescriptorV1(contribution.descriptor);
    if (!admitted.ok || admitted.descriptor.settingsPageId !== offer.destination.localId) continue;
    const listInstances = contribution.operations.find((operation) => operation.role === 'listInstances')?.action;
    return listInstances === undefined ? null
      : { source: { pluginId, localId: contributionId }, purpose: admitted.descriptor.purpose, listInstances };
  }
  return null;
}
