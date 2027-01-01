/**
 * The GitLab merge-request writes, as controls a person can actually press.
 *
 * The three Actions have existed and been tested for a while; what did not exist
 * was anything that renders them, and an Action a Triage source's detail renderer
 * does not render is an Action nobody can reach. This file is that rendering, and
 * nothing more:
 *
 * - **No confirmation is asked here.** Each write declares host-owned
 *   confirmation metadata in the manifest, and the canonical Action gate raises
 *   it before the handler runs. A second "are you sure" in this panel would be a
 *   competing owner of one decision, and the one the user answered would be the
 *   one that did not count.
 * - **No input is composed by hand.** Every dispatch payload is built by
 *   `./mutations.js` through the write contract's own schema, so a payload this
 *   panel cannot legally form becomes an absent control rather than a button
 *   whose every press is rejected at the daemon.
 * - **No outcome is flattened.** A merge that was SCHEDULED is not a merge; a
 *   refusal that never left this process is not a failure; and a write whose
 *   confirming read could not settle may already have landed. Each is reported as
 *   itself, because the alternative is a user pressing merge twice.
 *
 * The head-pinned writes (merge, mark-ready) are offered only when their pin can
 * be built from the mounted observation. GitLab consumes that pin as its own
 * `sha` precondition, and a merge dispatched without it is unconditional — so an
 * unavailable pin withholds the control, and says so, instead of quietly
 * widening the write. Close needs no pin and is offered regardless, because
 * removing a capability that works is its own defect.
 */

import * as React from 'react';
import type { PluginUiActionControlController } from '@happier-dev/plugin-sdk/ui';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import {
  Banner,
  Row,
  Stack,
  Text,
  TextField,
  Action,
  projectPluginActionControlExecutionV1,
  usePluginTranslation,
  type PluginActionExecution,
  type PluginTranslate,
  type TextTone,
} from '@happier-dev/plugin-ui';
import {
  completeTriagePostMutationIfNeeded,
  useTriagePostMutationCompletion,
} from '@happier-dev/triage-sources/ui';
import {
  describeTriageSourceFailureV1,
  type TriageDetailSurfaceInputV1,
  type TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';

import {
  GITLAB_PLUGIN_ID,
  GITLAB_TRIAGE_MUTATION_ACTION_IDS,
} from '../../triage/contribution.js';
import {
  buildGitlabMergeRequestCloseInputV1,
  buildGitlabMergeRequestMarkReadyInputV1,
  buildGitlabMergeRequestMergeInputV1,
  buildGitlabMergeRequestReopenInputV1,
  buildGitlabReviewerChangeInputV1,
  buildGitlabDiscussionResolutionInputV1,
  buildGitlabIssueCloseInputV1,
  buildGitlabIssueReopenInputV1,
  buildGitlabIssueAssignInputV1,
  buildGitlabIssueLabelInputV1,
  gitlabOfferedIssueWritesV1,
  gitlabOfferedMergeRequestWritesV1,
  gitlabWriteMayHaveChangedProviderStateV1,
  projectGitlabWriteOutcomeV1,
  type GitlabConfirmedDiscussionV1,
  type GitlabWriteIdV1,
  type GitlabWriteEffectV1,
  type GitlabWriteOutcomeV1,
} from './mutations.js';

/**
 * The three write payloads, as one union. Each is already parsed by its own
 * contract schema, so this names what may be dispatched without widening it to
 * an untyped bag.
 */
type GitlabWriteInputV1 = JsonValue;

const ACTION_BY_WRITE = Object.freeze({
  merge: Object.freeze({
    pluginId: GITLAB_PLUGIN_ID,
    localId: GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestMerge,
  }),
  markReady: Object.freeze({
    pluginId: GITLAB_PLUGIN_ID,
    localId: GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestMarkReady,
  }),
  close: Object.freeze({
    pluginId: GITLAB_PLUGIN_ID,
    localId: GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestClose,
  }),
  mergeRequestReopen: Object.freeze({
    pluginId: GITLAB_PLUGIN_ID,
    localId: GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestReopen,
  }),
  reviewerChange: Object.freeze({
    pluginId: GITLAB_PLUGIN_ID,
    localId: GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestReviewerChange,
  }),
  discussionResolution: Object.freeze({
    pluginId: GITLAB_PLUGIN_ID,
    localId: GITLAB_TRIAGE_MUTATION_ACTION_IDS.mergeRequestDiscussionResolution,
  }),
  issueClose: Object.freeze({
    pluginId: GITLAB_PLUGIN_ID,
    localId: GITLAB_TRIAGE_MUTATION_ACTION_IDS.issueClose,
  }),
  issueReopen: Object.freeze({
    pluginId: GITLAB_PLUGIN_ID,
    localId: GITLAB_TRIAGE_MUTATION_ACTION_IDS.issueReopen,
  }),
  issueAssign: Object.freeze({
    pluginId: GITLAB_PLUGIN_ID,
    localId: GITLAB_TRIAGE_MUTATION_ACTION_IDS.issueAssign,
  }),
  issueLabel: Object.freeze({
    pluginId: GITLAB_PLUGIN_ID,
    localId: GITLAB_TRIAGE_MUTATION_ACTION_IDS.issueLabel,
  }),
});

/** What one settled write is presented as. */
type SettledWriteV1 = Readonly<{ tone: TextTone; title: string; detail?: string }>;

function describeWriteFailure(failure: TriageSourceFailureV1, title: string, text: PluginTranslate): string {
  const reason = describeTriageSourceFailureV1(failure, title, text);
  // The code is the only reason left when no sentence names one; beside a sentence it helps nobody.
  return [reason === title ? `${text('plugins.gitlab.ui.mutations.failure.code', 'Code')}: ${failure.code}` : reason,
    ...(failure.detail === undefined ? [] : [failure.detail])].join('\n');
}

function describeRefusal(
  reason: string,
  dispatched: boolean,
  text: PluginTranslate,
  issueWrite: boolean,
): string {
  if (issueWrite) {
    return text(
      dispatched
        ? 'plugins.gitlab.ui.mutations.issue.refused.dispatched'
        : 'plugins.gitlab.ui.mutations.issue.refused.local',
      dispatched
        ? 'GitLab rejected this issue change after it was dispatched.'
        : 'Nothing was written: GitLab reports this issue cannot accept that change.',
    );
  }
  switch (reason) {
    case 'headAdvanced':
      return text(
        'plugins.gitlab.ui.mutations.refused.headAdvanced',
        'Nothing was written: new commits arrived after the ones you looked at.',
      );
    case 'notMergeable':
      return text(
        'plugins.gitlab.ui.mutations.refused.notMergeable',
        'GitLab will not merge this yet. Its checks, approvals or conflicts are still in the way.',
      );
    case 'mergeAttemptFailed':
      // GitLab's 422. The merge RAN. Retrying is not the advice.
      return text(
        'plugins.gitlab.ui.mutations.refused.mergeAttemptFailed',
        'GitLab tried to merge and the merge itself failed. Open it on GitLab before trying again.',
      );
    case 'shaRequired':
      return text(
        'plugins.gitlab.ui.mutations.refused.shaRequired',
        'GitLab required the commit this merge was pinned to and did not receive it.',
      );
    case 'mutationRejected':
      return text(
        'plugins.gitlab.ui.mutations.refused.mutationRejected',
        'GitLab rejected this change and performed none of it.',
      );
    default:
      return dispatched
        ? text(
          'plugins.gitlab.ui.mutations.refused.notOpen',
          'Nothing was written: GitLab reports this merge request is no longer open.',
        )
        : text(
          'plugins.gitlab.ui.mutations.refused.notOpenLocal',
          'Nothing was written: this merge request is no longer open.',
        );
  }
}

function describeApplied(
  effect: GitlabWriteEffectV1,
  text: PluginTranslate,
  issueWrite: boolean,
): SettledWriteV1 {
  switch (effect) {
    case 'merged':
      return {
        tone: 'secondary',
        title: text(
          'plugins.gitlab.ui.mutations.merge.merged',
          'Merged. GitLab confirmed this merge request is merged.',
        ),
      };
    case 'scheduled':
      // Deliberately NOT done. Nothing has merged yet: it is in progress.
      return {
        tone: 'neutral',
        title: text(
          'plugins.gitlab.ui.mutations.merge.scheduled',
          'GitLab accepted this and will merge it later — it is queued, not merged.',
        ),
      };
    case 'ready':
      return {
        tone: 'secondary',
        title: text(
          'plugins.gitlab.ui.mutations.markReady.ready',
          'Ready for review.',
        ),
      };
    case 'reopened':
      return {
        tone: 'secondary',
        title: text(
          'plugins.gitlab.ui.mutations.reopen.reopened',
          'Reopened. GitLab confirmed this entry is open.',
        ),
      };
    case 'reviewersChanged':
      return {
        tone: 'secondary',
        title: text(
          'plugins.gitlab.ui.mutations.reviewers.updated',
          'Reviewers updated. GitLab confirmed the new reviewer set.',
        ),
      };
    case 'discussionStateChanged':
      return {
        tone: 'secondary',
        title: text(
          'plugins.gitlab.ui.mutations.discussion.updated',
          'Discussion updated. GitLab confirmed its resolution state.',
        ),
      };
    case 'assigneesChanged':
      return {
        tone: 'secondary',
        title: text(
          'plugins.gitlab.ui.mutations.assignees.updated',
          'Assignees updated. GitLab confirmed the new assignee set.',
        ),
      };
    case 'labelsChanged':
      return {
        tone: 'secondary',
        title: text(
          'plugins.gitlab.ui.mutations.labels.updated',
          'Labels updated. GitLab confirmed the new label set.',
        ),
      };
    default:
      if (issueWrite) {
        return {
          tone: 'secondary',
          title: text(
            'plugins.gitlab.ui.mutations.issue.closed',
            'Closed. GitLab confirmed this issue is closed.',
          ),
        };
      }
      return {
        tone: 'secondary',
        title: text(
          'plugins.gitlab.ui.mutations.close.closed',
          'Closed. GitLab confirmed this merge request is closed.',
        ),
      };
  }
}

function projectSettledWrite(
  write: GitlabWriteIdV1,
  outcome: Exclude<GitlabWriteOutcomeV1, { kind: 'rejected' }> | null,
  text: PluginTranslate,
): SettledWriteV1 | null {
  if (outcome === null) return null;
  const issueWrite = write === 'issueClose' || write === 'issueReopen'
    || write === 'issueAssign' || write === 'issueLabel';
  switch (outcome.kind) {
    case 'applied':
      return describeApplied(outcome.effect, text, issueWrite);
    case 'reconfirmationRequired':
      return {
        tone: 'attention',
        title: issueWrite
          ? text(
            'plugins.gitlab.ui.mutations.issue.reconfirm',
            'Nothing was written: this issue changed after you read it. Reload and decide again.',
          )
          : text(
            'plugins.gitlab.ui.mutations.reconfirm',
            'Nothing was written: this merge request changed after you read it. Reload and decide again.',
          ),
      };
    case 'refused': {
      const title = describeRefusal(outcome.reason, outcome.dispatched, text, issueWrite);
      const detail = [
        ...(outcome.failure === undefined ? [] : [describeWriteFailure(outcome.failure, title, text)]),
        ...(outcome.messages ?? []),
      ].join('\n');
      return { tone: 'warning', title,
        ...(detail === '' ? {} : { detail }) };
    }
    case 'unconfirmed': {
      // The request reached GitLab and its effect is unproven. This must never
      // read as "nothing happened", and never as a simple retry.
      const title = text(
        'plugins.gitlab.ui.mutations.unconfirmed',
        'GitLab received this and could not confirm the result. Reload before trying again — it may already have taken effect.',
      );
      return {
        tone: 'warning',
        title,
        ...(outcome.failure === undefined
          ? {}
          : { detail: describeTriageSourceFailureV1(outcome.failure, title, text) }),
      };
    }
    case 'unavailable': {
      const title = text(
        'plugins.gitlab.ui.mutations.unavailable',
        'Nothing was attempted. GitLab could not be reached or would not allow this.',
      );
      return { tone: 'danger', title, detail: describeWriteFailure(outcome.failure, title, text) };
    }
    case 'declined':
      return {
        tone: 'neutral',
        title: text(
          'plugins.gitlab.ui.mutations.declined',
          'You declined the confirmation, so nothing was written.',
        ),
      };
    case 'uncertain':
      return {
        tone: 'warning',
        title: issueWrite
          ? text(
            'plugins.gitlab.ui.mutations.issue.outcomeUnknown',
            'The outcome is unknown. Reload this issue before trying again.',
          )
          : text(
            'plugins.gitlab.ui.mutations.outcomeUnknown',
            'The outcome is unknown. Reload this merge request before trying again.',
          ),
      };
    default:
      return {
        tone: 'danger',
        title: text(
          'plugins.gitlab.ui.mutations.unreadable',
          'This build could not read what GitLab answered.',
        ),
      };
  }
}

type GitlabWriteControlProps = Readonly<{
  write: GitlabWriteIdV1;
  input: GitlabWriteInputV1 | null;
  label: string;
  labelKey?: string;
  variant: 'primary' | 'secondary';
  onDiscussionConfirmed?: (discussion: GitlabConfirmedDiscussionV1) => void;
}>;

function SettledWriteBanner({
  settled,
}: Readonly<{ settled: SettledWriteV1 | null }>): React.ReactElement | null {
  if (settled === null) return null;
  return (
    <Banner
      tone={settled.tone}
      title={settled.title}
      {...(settled.detail === undefined ? {} : { description: settled.detail })}
    />
  );
}

/**
 * One write: its button, and the fact its last press settled on.
 *
 * The two are handed out apart because buttons may share a line and a notice may not: beside a
 * button it keeps its one-line width and runs, with the next button, past a phone's edge.
 *
 * It takes a payload that already exists. A write whose input cannot be built is
 * not mounted as a dead button here — the panel withholds it and says why —
 * because a control that is present and can never work reads as a permission
 * problem, which is a different fact from a head GitLab has not reported yet.
 * Each write is its own component, so mounting one conditionally changes no other
 * control's hook order.
 */
function useGitlabWriteControl({
  write,
  input,
  label,
  labelKey,
  variant,
  onDiscussionConfirmed,
}: GitlabWriteControlProps): Readonly<{ control: React.ReactElement; feedback: React.ReactElement }> {
  const text = usePluginTranslation();
  const [controllerExecution, setControllerExecution] = React.useState<PluginActionExecution<unknown>>({ status: 'idle' });
  const completePostMutation = useTriagePostMutationCompletion();
  const run: PluginUiActionControlController = {
    prepare() {
      if (input === null) return null;
      setControllerExecution({ status: 'pending' });
      return { input };
    },
    onSettled(execution) {
      const settled = projectPluginActionControlExecutionV1(execution, text);
      setControllerExecution(settled);
      const outcome = projectGitlabWriteOutcomeV1(write, settled);
      if (outcome?.kind === 'applied' && outcome.discussion !== undefined) {
        onDiscussionConfirmed?.(outcome.discussion);
      }
      void completeTriagePostMutationIfNeeded(completePostMutation, settled, () => gitlabWriteMayHaveChangedProviderStateV1(outcome));
    },
  };

  const outcome = projectGitlabWriteOutcomeV1(write, controllerExecution);

  return {
    control: (
      <Action.Control
        title={label}
        {...(labelKey === undefined ? {} : { titleKey: labelKey })}
        variant={variant}
        disabled={input === null}
        action={ACTION_BY_WRITE[write]}
        controller={run}
      />
    ),
    feedback: outcome?.kind === 'rejected'
      ? <Action.Failure execution={outcome.execution} />
      : <SettledWriteBanner settled={projectSettledWrite(write, outcome, text)} />,
  };
}

/** One write on its own line, its notice beneath it. */
function GitlabWriteControl(props: GitlabWriteControlProps): React.ReactElement {
  const { control, feedback } = useGitlabWriteControl(props);
  return (
    <Stack gap="small">
      <Row gap="small">{control}</Row>
      {feedback}
    </Stack>
  );
}

function parseNames(value: string): readonly string[] {
  const name = value.trim();
  return name === '' ? [] : [name];
}

/**
 * The per-kind delta-control vocabulary, stated once: the key and the exact
 * English fallback beside it, so the source stays the one place the sentence
 * lives and the catalog entries must match it byte for byte.
 */
const DELTA_CONTROL_VOCABULARY: Readonly<Record<'reviewers' | 'assignees' | 'labels', Readonly<{
  fieldKey: string;
  fieldLabel: string;
  addKey: string;
  addLabel: string;
  removeKey: string;
  removeLabel: string;
}>>> = Object.freeze({
  reviewers: Object.freeze({
    fieldKey: 'plugins.gitlab.ui.mutations.reviewers.field',
    fieldLabel: 'Reviewer username',
    addKey: 'plugins.gitlab.ui.mutations.reviewers.add',
    addLabel: 'Add reviewers',
    removeKey: 'plugins.gitlab.ui.mutations.reviewers.remove',
    removeLabel: 'Remove reviewers',
  }),
  assignees: Object.freeze({
    fieldKey: 'plugins.gitlab.ui.mutations.assignees.field',
    fieldLabel: 'Assignee username',
    addKey: 'plugins.gitlab.ui.mutations.assignees.add',
    addLabel: 'Add assignees',
    removeKey: 'plugins.gitlab.ui.mutations.assignees.remove',
    removeLabel: 'Remove assignees',
  }),
  labels: Object.freeze({
    fieldKey: 'plugins.gitlab.ui.mutations.labels.field',
    fieldLabel: 'Label name',
    addKey: 'plugins.gitlab.ui.mutations.labels.add',
    addLabel: 'Add labels',
    removeKey: 'plugins.gitlab.ui.mutations.labels.remove',
    removeLabel: 'Remove labels',
  }),
});

function NamedDeltaControls({ input, kind }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  kind: 'reviewers' | 'assignees' | 'labels';
}>): React.ReactElement {
  const text = usePluginTranslation();
  const [value, setValue] = React.useState('');
  const names = parseNames(value);
  const build = (operation: 'add' | 'remove') => kind === 'reviewers'
    ? buildGitlabReviewerChangeInputV1(input, operation, names)
    : kind === 'assignees'
      ? buildGitlabIssueAssignInputV1(input, operation, names)
      : buildGitlabIssueLabelInputV1(input, operation, names);
  const write: GitlabWriteIdV1 = kind === 'reviewers'
    ? 'reviewerChange'
    : kind === 'assignees' ? 'issueAssign' : 'issueLabel';
  const vocabulary = DELTA_CONTROL_VOCABULARY[kind];
  const add = useGitlabWriteControl({ write, input: build('add'), variant: 'secondary',
    label: text(vocabulary.addKey, vocabulary.addLabel), labelKey: vocabulary.addKey });
  const remove = useGitlabWriteControl({ write, input: build('remove'), variant: 'secondary',
    label: text(vocabulary.removeKey, vocabulary.removeLabel), labelKey: vocabulary.removeKey });
  return (
    <Stack gap="small">
      <TextField
        label={text(vocabulary.fieldKey, vocabulary.fieldLabel)}
        value={value}
        onChange={setValue}
      />
      <Row gap="small" wrap>
        {add.control}
        {remove.control}
      </Row>
      {add.feedback}
      {remove.feedback}
    </Stack>
  );
}

/**
 * The GitLab write controls for one mounted merge request.
 *
 * They exist only while the entry is an OPEN merge request, because all three
 * Actions transition an open merge request and GitLab refuses every one of them
 * on any other state. An issue, or a merge request already merged or closed, is
 * offered no control rather than one that could only be refused.
 */
export function GitlabMutationControls({
  input,
}: Readonly<{ input: TriageDetailSurfaceInputV1 }>): React.ReactElement | null {
  const text = usePluginTranslation();
  const mergeRequestWrites = gitlabOfferedMergeRequestWritesV1({
    kindId: input.observation.entryRef.kindId,
    state: input.observation.snapshot.state,
  });

  // Each payload is built by the write contract's own schema, so a payload this
  // panel cannot legally form becomes an absent control rather than a button
  // whose every press is rejected at the daemon. The two head-pinned writes are
  // therefore absent exactly when the observation carries no head commit; close
  // needs none and is unaffected.
  const mergeInput = buildGitlabMergeRequestMergeInputV1(input);
  const markReadyInput = buildGitlabMergeRequestMarkReadyInputV1(input);
  const closeInput = buildGitlabMergeRequestCloseInputV1(input);
  const reopenInput = buildGitlabMergeRequestReopenInputV1(input);
  const issueWrites = gitlabOfferedIssueWritesV1({
    kindId: input.observation.entryRef.kindId,
    state: input.observation.snapshot.state,
  });
  const issueCloseInput = buildGitlabIssueCloseInputV1(input);
  const issueReopenInput = buildGitlabIssueReopenInputV1(input);

  if (mergeRequestWrites.length === 0 && issueWrites.length === 0) return null;
  // A withheld head-pinned write is announced rather than silently missing: a
  // reader who cannot see Merge is owed the reason, and "GitLab has not reported
  // this merge request's head yet" is a different fact from "you may not merge".
  const headPinUnavailable = mergeRequestWrites.includes('merge')
    && (mergeInput === null || markReadyInput === null);

  return (
    <Stack gap="large">
      <Text variant="label">
        {input.observation.entryRef.kindId === 'issue'
          ? text('plugins.gitlab.ui.mutations.issue.title', 'Issue actions')
          : text('plugins.gitlab.ui.mutations.title', 'Merge request actions')}
      </Text>
      <Stack gap="small">
        {!mergeRequestWrites.includes('merge') || mergeInput === null ? null : (
          <GitlabWriteControl
            write="merge"
            input={mergeInput}
            label={text('plugins.gitlab.ui.mutations.merge.button', 'Merge')}
            labelKey="plugins.gitlab.ui.mutations.merge.button"
            variant="primary"
          />
        )}
        {!mergeRequestWrites.includes('markReady') || markReadyInput === null ? null : (
          <GitlabWriteControl
            write="markReady"
            input={markReadyInput}
            label={text('plugins.gitlab.ui.mutations.markReady.button', 'Mark ready for review')}
            labelKey="plugins.gitlab.ui.mutations.markReady.button"
            variant="secondary"
          />
        )}
        {!mergeRequestWrites.includes('close') || closeInput === null ? null : (
          <GitlabWriteControl
            write="close"
            input={closeInput}
            label={text('plugins.gitlab.ui.mutations.close.button', 'Close')}
            labelKey="plugins.gitlab.ui.mutations.close.button"
            variant="secondary"
          />
        )}
        {!mergeRequestWrites.includes('mergeRequestReopen') || reopenInput === null ? null : (
          <GitlabWriteControl write="mergeRequestReopen" input={reopenInput} label="Reopen" labelKey="plugins.gitlab.ui.mutations.reopen.button" variant="secondary" />
        )}
        {!mergeRequestWrites.includes('reviewerChange') ? null : <NamedDeltaControls input={input} kind="reviewers" />}
        {!issueWrites.includes('issueClose') ? null : (
          <GitlabWriteControl write="issueClose" input={issueCloseInput} label="Close issue" labelKey="plugins.gitlab.ui.mutations.issue.close.button" variant="secondary" />
        )}
        {!issueWrites.includes('issueReopen') ? null : (
          <GitlabWriteControl write="issueReopen" input={issueReopenInput} label="Reopen issue" labelKey="plugins.gitlab.ui.mutations.issue.reopen.button" variant="secondary" />
        )}
        {!issueWrites.includes('issueAssign') ? null : <NamedDeltaControls input={input} kind="assignees" />}
        {!issueWrites.includes('issueLabel') ? null : <NamedDeltaControls input={input} kind="labels" />}
        {!mergeRequestWrites.includes('close') || closeInput === null ? null : (
          <Text
            variant="micro"
            tone="neutral"
            valueKey="plugins.gitlab.ui.mutations.close.description"
            fallback="A closed merge request stays on GitLab and can be reopened there."
          />
        )}
        {headPinUnavailable ? (
          <Text
            variant="micro"
            tone="warning"
            valueKey="plugins.gitlab.ui.mutations.pinUnavailable"
            fallback="GitLab has not reported this merge request’s latest commit, so it cannot be merged or marked ready from here yet."
          />
        ) : null}
      </Stack>
    </Stack>
  );
}

export function GitlabDiscussionResolutionControl({ input, discussionId, resolved, onDiscussionConfirmed }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  discussionId: string;
  resolved: boolean;
  onDiscussionConfirmed: (discussion: GitlabConfirmedDiscussionV1) => void;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const built = buildGitlabDiscussionResolutionInputV1(input, discussionId, !resolved);
  return built === null ? null : (
    <GitlabWriteControl
      write="discussionResolution"
      input={built}
      onDiscussionConfirmed={onDiscussionConfirmed}
      label={resolved
        ? text('plugins.gitlab.ui.mutations.discussion.reopen', 'Reopen discussion')
        : text('plugins.gitlab.ui.mutations.discussion.resolve', 'Resolve discussion')}
      labelKey={resolved
        ? 'plugins.gitlab.ui.mutations.discussion.reopen'
        : 'plugins.gitlab.ui.mutations.discussion.resolve'}
      variant="secondary"
    />
  );
}
