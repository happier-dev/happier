import * as React from 'react';
import { Button, Stack, Text, type PluginTranslate } from '@happier-dev/plugin-ui';
import {
  describeTriageSourceFailureV1 as failureDescription,
  formatTriageTimestampV1 as formatTimestamp,
  type TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';

import { GITHUB_RESPONSE_FAILURE_CODE } from '../../observations/githubResponseFailure.js';
import type { GithubRepositoryCapabilitiesV1 } from '../../triage/capabilities.js';
import type { GithubReadStateV1 } from './panelState.js';

/**
 * A write shares a wrapping row with its sibling. Its words (a notice, a reason) are never wider than that row, so
 * they wrap on a line of their own instead of running, with the next button, past a phone's edge.
 */
export const GITHUB_WRITE_IN_ROW_STYLE = Object.freeze({ maxWidth: '100%' as const });

/** The settled answer one write owes the reader who pressed it. */
export function describeGithubWriteFailure(
  failure: TriageSourceFailureV1,
  text: PluginTranslate,
  locale: string,
  fallback: string,
  uncertain = false,
): string {
  if (failure.class === 'rateLimit') {
    const time = failure.retryNotBeforeMs === undefined
      ? null
      : formatTimestamp(locale, failure.retryNotBeforeMs, 'absolute', failure.retryNotBeforeMs);
    if (uncertain) {
      return time === null
        ? text('plugins.github.ui.mutations.rate.uncertain', 'GitHub is limiting requests. This change may not have gone through. Open this entry again to check.')
        : text('plugins.github.ui.mutations.rate.uncertainUntil', 'GitHub is limiting requests until {time}. This change may not have gone through. Open this entry again to check.', { time });
    }
    return time === null
      ? text('plugins.github.ui.mutations.rate.limited', 'GitHub is limiting requests.')
      : text('plugins.github.ui.mutations.rate.limitedUntil', 'GitHub is limiting requests until {time}.', { time });
  }
  if (failure.code === GITHUB_RESPONSE_FAILURE_CODE.reviewOwnPullRequest && failure.detail !== undefined) {
    return text(`plugins.triage.sourceFailure.${failure.code}`, failure.detail);
  }
  // GitHub read the request and refused its values (the author as reviewer, an unknown name): this version is fine.
  if (failure.code === GITHUB_RESPONSE_FAILURE_CODE.unprocessable) {
    return text('plugins.github.ui.mutations.notAccepted', 'GitHub did not accept this change. Check what you entered.');
  }
  return failureDescription(failure, fallback, text);
}

export function githubOperationCapabilityReason(
  text: PluginTranslate,
  capabilities: GithubReadStateV1<GithubRepositoryCapabilitiesV1>,
  operation: keyof GithubRepositoryCapabilitiesV1['operations'],
): string | null {
  // A missing preflight is not a prohibition. The confirmed Action remains the
  // authority and already returns GitHub's typed permission failure. Only a
  // decisive provider fact disables an operation before dispatch.
  if (capabilities.kind !== 'ready') return null;
  const availability = capabilities.value.operations[operation];
  if (availability === undefined || availability.kind === 'available') return null;
  if (availability.code === 'repository_archived') {
    return text('plugins.github.ui.capabilities.archived', 'This repository is archived.');
  }
  if (availability.code === 'repository_unsupported') {
    return text('plugins.github.ui.capabilities.unsupported', 'This repository does not support this change.');
  }
  return null;
}

export function UnavailableOperationWrite({
  title,
  titleKey,
  reason,
  variant = 'secondary',
}: Readonly<{
  title: string;
  titleKey?: string;
  reason: string;
  variant?: 'primary' | 'secondary';
}>): React.ReactElement {
  return (
    <Stack gap="small" style={GITHUB_WRITE_IN_ROW_STYLE}>
      <Button
        title={title}
        titleKey={titleKey}
        variant={variant}
        disabled
        onPress={() => {}}
      />
      <Text variant="micro" tone="neutral" value={reason} />
    </Stack>
  );
}
