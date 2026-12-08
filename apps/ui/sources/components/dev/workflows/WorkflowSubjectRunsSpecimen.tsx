import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {
  WorkflowWaitCard,
  type WorkflowWaitPresentation,
} from '@happier-dev/plugin-ui/presentation';
import type { WorkflowRunPrivateMetadataV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowInvocationDetailV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { WorkflowSubjectRuns } from '@/components/workflows/run/WorkflowSubjectRuns';
import {
  createWorkflowInvocationIndexFixture,
  createWorkflowRunSummaryFixture,
} from '@/dev/testkit/fixtures/workflowRunFixtures';

export type WorkflowSubjectRunsSpecimenScene =
  | 'active'
  | 'none'
  | 'offline'
  | 'wait'
  | 'answered';

const NOW = Date.now();
const MINUTE = 60_000;
const at = (minutesAgo: number) =>
  new Date(NOW - minutesAgo * MINUTE).toISOString();
const named = (title: string): WorkflowRunPrivateMetadataV1 => ({
  kind: 'available',
  value: { title },
});

const RUNS = [
  createWorkflowRunSummaryFixture({
    id: 'deploy-preview',
    state: 'waiting_for_review',
    invocationAttentionRequired: true,
    attentionRequired: true,
    createdAt: at(11),
    updatedAt: at(2),
    stepProgress: { completed: 2, total: 4 },
  }),
  createWorkflowRunSummaryFixture({
    id: 'triage-prs',
    state: 'running',
    createdAt: at(2),
    updatedAt: at(1),
    stepProgress: { completed: 2, total: 3 },
  }),
  createWorkflowRunSummaryFixture({
    id: 'pr-review',
    state: 'failed',
    failureUnseen: true,
    attentionRequired: true,
    createdAt: at(64),
    updatedAt: at(60),
    finishedAt: at(60),
  }),
  createWorkflowRunSummaryFixture({
    id: 'weekly-bump',
    state: 'succeeded',
    createdAt: at(190),
    updatedAt: at(180),
    finishedAt: at(180),
    stepProgress: { completed: 4, total: 4 },
  }),
  createWorkflowRunSummaryFixture({
    id: 'a11y-sweep',
    state: 'succeeded',
    createdAt: at(26 * 60),
    updatedAt: at(25 * 60),
    finishedAt: at(25 * 60),
    stepProgress: { completed: 3, total: 3 },
  }),
];
const METADATA: Readonly<Record<string, WorkflowRunPrivateMetadataV1>> = {
  'deploy-preview': named('Deploy preview and ask to ship'),
  'triage-prs': named('Triage new pull requests'),
  'pr-review': named('PR review automation'),
  'weekly-bump': named('Weekly dependency bump'),
  'a11y-sweep': named('Nightly accessibility sweep'),
};
const WAIT_INDEX = createWorkflowInvocationIndexFixture({
  id: 'ship-approval',
  runId: 'deploy-preview',
  lifecycle: 'waiting_for_review',
  createdAt: at(2),
  updatedAt: at(2),
});
const ACTIVE_WAIT = WorkflowInvocationDetailV1Schema.parse({
  index: WAIT_INDEX,
  parentRevision: 1,
  progress: {
    kind: 'happier.workflow-progress.v1',
    blockKind: 'wait',
    invocationPath: { blockId: 'ship', scope: [] },
    attempt: WAIT_INDEX.attempt,
    logicalInvocationRecordId: WAIT_INDEX.id,
    wait: { waitKind: 'Deploy approval' },
    input: {
      document: {
        text: 'Ship to production?',
        references: [],
        attachments: [],
      },
      input: [],
    },
  },
});

const WAIT: WorkflowWaitPresentation = {
  invocationId: 'ship-approval',
  contentRevision: '1',
  title: 'Ship to production?',
  waitKind: 'Deploy approval',
  links: [
    {
      label: 'Preview',
      intent: { kind: 'pullRequest', url: 'https://preview-2481.example.dev' },
    },
    {
      label: '#2481',
      intent: {
        kind: 'pullRequest',
        url: 'https://forge.example/acme/web/pull/2481',
      },
    },
    {
      label: 'Checks',
      intent: {
        kind: 'pullRequest',
        url: 'https://forge.example/acme/web/pull/2481/checks',
      },
    },
  ],
  choices: [
    {
      id: 'ship',
      label: 'Ship it',
      description:
        'Deploys main @ 4f2a91c to production now. Notes publish once it is live.',
    },
    {
      id: 'hold',
      label: 'Hold until Monday',
      description:
        'Keeps the preview up and parks this lane until you answer again.',
      requireNote: true,
    },
    {
      id: 'rollback',
      label: 'Roll back the preview',
      description:
        'Removes the preview. This lane ends as skipped; the others finish.',
    },
  ],
};

const noop = () => {};

/**
 * Dev-only: the Workflow runs a pull request or issue shows (Triage detail), on fixture pages, and the full wait card
 * those runs open. `?scene=active|none|offline` draws the real `WorkflowSubjectRuns`; `wait|answered` the real
 * `WorkflowWaitCard`. No Workflow Action is reached.
 */
export function WorkflowSubjectRunsSpecimen(
  props: Readonly<{ scene: WorkflowSubjectRunsSpecimenScene }>,
) {
  const { theme } = useUnistyles();
  const waitTheme = usePluginUiTheme(theme);
  const [selected, setSelected] = React.useState<string | undefined>('hold');
  const [note, setNote] = React.useState('');
  const scene = props.scene;
  return (
    <ItemList testID="workflow-subject-runs-specimen">
      <PageHeader
        title="Retry reconnect with backoff"
        description="#2481 · Mara Okafor wants to merge 3 commits into main"
      />
      {scene === 'active' ? (
        <WorkflowSubjectRuns
          read={{
            kind: 'ready',
            runs: RUNS,
            metadataByRunId: METADATA,
            activeWaits: [ACTIVE_WAIT],
            hasMore: false,
          }}
          onOpenRun={noop}
          onOpenWait={noop}
          onStart={noop}
          onLoadMore={noop}
        />
      ) : null}
      {scene === 'none' ? (
        <WorkflowSubjectRuns
          read={{
            kind: 'ready',
            runs: [],
            metadataByRunId: {},
            hasMore: false,
          }}
          onOpenRun={noop}
          onOpenWait={noop}
          onStart={noop}
          onLoadMore={noop}
        />
      ) : null}
      {scene === 'offline' ? (
        <WorkflowSubjectRuns
          read={{
            kind: 'offline',
            runs: RUNS.slice(1),
            metadataByRunId: METADATA,
            hasMore: true,
          }}
          onOpenRun={noop}
          onOpenWait={noop}
          onStart={noop}
          onLoadMore={noop}
        />
      ) : null}
      {scene === 'wait' || scene === 'answered' ? (
        <ItemGroup title="Your answer" surface="none">
          <View style={{ maxWidth: 420 }}>
            <WorkflowWaitCard
              wait={
                scene === 'answered'
                  ? {
                      ...WAIT,
                      settlement: {
                        kind: 'answered',
                        choiceLabel: 'Hold until Monday',
                        note: 'Waiting for the Monday release train; the preview stays up.',
                      },
                    }
                  : WAIT
              }
              theme={waitTheme}
              selectedId={selected}
              onSelect={setSelected}
              note={note}
              onNoteChange={setNote}
              noteLabel="Add a reason to hold"
              onOpenResource={noop}
              settlementLabel={
                scene === 'answered' ? 'Answered by you · 14:16' : undefined
              }
              testIDPrefix="review-wait"
            />
          </View>
        </ItemGroup>
      ) : null}
    </ItemList>
  );
}
