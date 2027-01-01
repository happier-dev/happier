import * as React from 'react';
import { ErrorState, Stack, TechnicalDetailsDisclosure, usePluginTranslation, type PluginTranslate } from '@happier-dev/plugin-ui';
import { describeTriageSourceFailureV1, type TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import type { GithubReadFailureV1 } from './readBoundary.js';

/**
 * The sentence a walk owes its reader when it stopped without finishing.
 *
 * Only the changed-file plane has a documented ceiling, so only it supplies a
 * ceiling sentence. A plane with no ceiling never claims one — saying "GitHub
 * caps this list" about a timeline would be a fact this product invented.
 */
export function incompleteDescription(
  text: PluginTranslate,
  incomplete: 'ceiling' | 'pagination' | null,
  ceilingSentence: string | null,
): string | null {
  if (incomplete === 'pagination') {
    return text(
      'plugins.github.ui.incompletePagination',
      'GitHub offered another page in a form this build will not follow, so this list'
        + ' stops here.',
    );
  }
  return incomplete === 'ceiling' ? ceilingSentence : null;
}

/** The source and dispatch owners' exact codes stay behind the shared disclosure. */
function githubReadFailureLines(failures: readonly (GithubReadFailureV1 | null)[], text: PluginTranslate) {
  const requestIds = new Set(failures.flatMap(failure => failure?.requestId === undefined ? [] : [failure.requestId]));
  const lines = failures.flatMap(failure => failure === null ? [] : [{
    key: failure.code,
    label: text('plugins.github.ui.readFailure.code', 'Code'),
    value: [...new Set([failure.code, ...(failure.diagnostics?.map(value => value.code) ?? [])]),
      ...(failure.retryable === undefined ? [] : [`retryable=${failure.retryable}`])].join('\n'),
  }, ...(failure.detail === undefined ? [] : [{
    key: `${failure.code}:detail`,
    label: text('plugins.github.ui.readFailure.detail', 'Reason'),
    value: failure.detail,
  }])]);
  const distinctLines = lines.filter((line, index) => lines.findIndex(other => other.value === line.value) === index)
    .map((line, index) => ({ ...line, key: `${index}:${line.key}` }));
  if (requestIds.size > 0) distinctLines.push({
    key: 'requestIds',
    label: text('plugins.github.ui.readFailure.requestId', 'Request ID'),
    value: [...requestIds].join('\n'),
  });
  return distinctLines;
}

export function GithubReadFailureDetails({ failures }: Readonly<{ failures: readonly (GithubReadFailureV1 | null)[] }>): React.ReactElement | null {
  const text = usePluginTranslation();
  return <TechnicalDetailsDisclosure title={text('plugins.github.ui.parity.details', 'Details')} lines={githubReadFailureLines(failures, text)} />;
}

export function isRetryableGithubReadFailure(failure: GithubReadFailureV1 | null): boolean {
  return failure !== null && (failure.retryable ?? failure.class === 'transient');
}

export function describeGithubReadFailure(
  failure: TriageSourceFailureV1 | null,
  fallback: string,
  text: PluginTranslate,
): string {
  if (failure?.code === 'plugin_connected_account_native_unavailable') {
    return text(
      'plugins.scm.forge.github.failure.plugin_connected_account_native_unavailable',
      'GitHub isn’t signed in on this Machine. Sign in there with the gh command.',
    );
  }
  return describeTriageSourceFailureV1(failure, fallback, text);
}

/** The shared read failure presentation for Activity, Overview, Files and Checks. */
export function GithubReadFailure(props: Readonly<{
  title: string;
  titleKey?: string;
  failures: readonly (GithubReadFailureV1 | null)[];
  layout?: 'line';
  refresh?: () => unknown;
  /** A manual recovery the caller already offered, including after signing in again. */
  onRetry?: () => unknown;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const onRetry = props.onRetry ?? (props.failures.some(isRetryableGithubReadFailure) ? props.refresh : undefined);
  const inline = props.layout === 'line';
  const failure = <ErrorState title={props.title} titleKey={props.titleKey}
    kind={inline ? 'unavailable' : undefined}
    layout={props.layout}
    description={describeGithubReadFailure(props.failures[0] ?? null,
      text('plugins.github.ui.readFailed', 'GitHub could not complete this read.'), text)}
    details={inline ? githubReadFailureLines(props.failures, text).map(({ label, value }) => `${label}: ${value}`).join('\n') : undefined}
    onRetry={onRetry}
    retryLabel={onRetry === undefined ? undefined : text('forgeCi.state.retry', 'Retry')}
  />;
  if (inline) return failure;
  return <Stack gap="small">
    {failure}
    <GithubReadFailureDetails failures={props.failures} />
  </Stack>;
}
