import * as React from 'react';
import {
  isSameActionInputOptionValue,
  readActionInputOptionValue,
  type ActionInputOption,
} from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { ReviewReviewerSelectionV1Schema, reviewReviewersForEngineIdsV1, type ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import type { WorkflowInputDefinition } from '@happier-dev/protocol/workflows/workflowV1';

import { useExecutableParticipantLabels } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { resolveExecutionRunBackendLabel } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import { useSharePrincipalNames } from '@/components/sharing/sharePrincipalNames';
import { presentSharePrincipal, sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { resolveReviewEngineTarget } from '@/sync/domains/reviews/reviewEngineCatalog';
import { t } from '@/text';

/** An input holding whole Reviewer selections, chosen from the engine list `review.start` offers. */
export function isReviewerChoiceInput(definition: Pick<WorkflowInputDefinition, 'valueType' | 'optionsSourceId'>): boolean {
  return definition.valueType === 'json' && definition.optionsSourceId === 'review.engines.available';
}

/**
 * One choice per engine, holding the Reviewer it stands for. A saved Reviewer keeps its own settings: it takes its
 * engine's place, and one no engine names (a Role, a Preset, a Session, a person) stays as a choice of its own.
 */
export function useReviewerInputOptions(value: unknown, engines: readonly ActionInputOption[], serverId: string | null): readonly ActionInputOption[] {
  const saved = React.useMemo(() => (Array.isArray(value) ? value : []).flatMap((entry) => {
    const parsed = ReviewReviewerSelectionV1Schema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  }), [value]);
  const labels = useWorkflowReviewerLabels(saved, serverId);
  return React.useMemo(() => {
    const left = saved.map((reviewer, index) => ({ reviewer, value: readActionInputOptionValue(projectNativeJsonValueForTransport(reviewer)),
      label: labels[index]! }));
    const options = engines.map((option) => {
      if (typeof option.value !== 'string') return option;
      const engineId = option.value;
      const at = left.findIndex(entry => entry.reviewer.kind === 'engine' && entry.reviewer.engineId === engineId);
      const kept = at < 0 ? undefined : left.splice(at, 1)[0]?.value;
      return { ...option, value: kept ?? reviewReviewersForEngineIdsV1([engineId])[0]! };
    });
    for (const entry of left) {
      if (entry.value !== undefined && !options.some(option => isSameActionInputOptionValue(option.value, entry.value!))) {
        options.push({ value: entry.value, label: entry.label });
      }
    }
    return options;
  }, [engines, labels, saved]);
}

export function useWorkflowReviewerLabels(reviewers: readonly ReviewReviewerSelectionV1[], serverId: string | null): readonly string[] {
  const participants = React.useMemo(() => reviewers.map((reviewer) => {
    if (reviewer.kind === 'engine' || reviewer.kind === 'person') return undefined;
    const { includeSessionTranscript: _transcript, ...participant } = reviewer;
    return participant;
  }), [reviewers]);
  const labels = useExecutableParticipantLabels(participants, serverId);
  const people = React.useMemo(() => reviewers.flatMap(reviewer => reviewer.kind === 'person' ? [reviewer.principal] : []), [reviewers]);
  const { names } = useSharePrincipalNames(people.length > 0 ? people : null, serverId);
  return React.useMemo(() => reviewers.map((reviewer, index) => describeReviewer(reviewer, labels[index], names)), [reviewers, labels, names]);
}

function describeReviewer(reviewer: ReviewReviewerSelectionV1, label: string | undefined, names: ReadonlyMap<string, string> | null): string {
  if (reviewer.kind === 'engine') return resolveExecutionRunBackendLabel(resolveReviewEngineTarget(reviewer.engineId)) ?? reviewer.engineId;
  if (reviewer.kind === 'person') return presentSharePrincipal({ ref: reviewer.principal, name: names?.get(sharePrincipalKey(reviewer.principal)) ?? null }).displayName;
  return label ?? t('runPage.intentTitles.review');
}
