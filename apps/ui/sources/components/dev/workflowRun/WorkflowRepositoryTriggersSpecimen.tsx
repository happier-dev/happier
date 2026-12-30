import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import * as React from 'react';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useControlledWorkflowEditorDraftStore } from '@/components/workflows/editor/workflowEditorDraftStore';
import { WorkflowEditorBody, type WorkflowEditorView } from '@/components/workflows/screens/WorkflowEditorBody';
import { formatTriggerSetSentence } from '@/components/workflows/triggers/formatTriggerSummary';
import { WorkflowTriggerSection } from '@/components/workflows/triggers/WorkflowTriggerSection';
import { REPOSITORY_PULL_REQUEST_EVENT_REF } from '@/components/workflows/triggers/workflowTriggerStarts';
import { EMPTY_WORKFLOW_TRIGGER_DRAFT, projectWorkflowTriggerRows, type WorkflowTriggerDraft } from '@/components/workflows/triggers/workflowTriggerDraft';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

const SCENES = ['empty', 'schedule', 'pullRequest', 'both', 'account'] as const;
type Scene = (typeof SCENES)[number];
export const isWorkflowRepositoryTriggersScene = (scene: string | undefined): scene is Scene => SCENES.some(known => known === scene);

const NAMES = ['Sign up', 'Sign in', 'Search', 'Product page', 'Checkout'];
const REF = '11111111-1111-4111-8111-111111111111';
const FILE = 'repo:.happier/workflows/shop-tests.yaml';
const MACHINE = createMachineFixture({ id: 'mac', metadata: createMachineMetadataFixture({ host: 'macbook-pro', displayName: 'MacBook Pro', homeDir: '/Users/sam' }) });
const WHERE = { machineId: MACHINE.id, directory: '/Users/sam/shop' };
const START_CONTEXT = { repositoryFile: { githubRepository: 'acme/shop' } };
const saved = { revision: 1, enabled: true, createdAt: 1, updatedAt: 1, nextRunAt: null, triggerDefinitionEnvelope: null };
const NIGHTLY = { ...saved, id: 'nightly', kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 2 * * *', everyMs: null, timezone: null } };
const PULL_REQUEST = { ...saved, id: 'pull-requests', kind: 'pluginEvent', eventRef: REPOSITORY_PULL_REQUEST_EVENT_REF, sourceInstanceId: 'shop',
    sourceConfig: {}, sourceContractVersion: 1, displayLabel: 'acme/shop', filter: null, maximumObservationAgeMs: null,
    observationTransport: { kind: 'durablePush', endpointMaterializationRef: { machineId: MACHINE.id } } };
const TRIGGERS = { empty: [], schedule: [NIGHTLY], pullRequest: [PULL_REQUEST], both: [NIGHTLY, PULL_REQUEST], account: [PULL_REQUEST] } as const;

/** Dev-only: what starts a Workflow file of a repository, and `account` for a saved Workflow beside it. No RPC is issued. */
export function WorkflowRepositoryTriggersSpecimen(props: Readonly<{ scene: Scene }>) {
    const account = props.scene === 'account';
    const [draft, setDraft] = React.useState(() => ({
        ...createWorkflowEditorDraft({ draftId: `repository-triggers-${props.scene}`, name: 'Shop tests',
            blocks: NAMES.map((name, index) => ({ kind: 'workflow' as const, id: `t${index}`, name, workflowRef: REF, input: {} })) }),
        purpose: 'suite' as const,
    }));
    const draftStore = useControlledWorkflowEditorDraftStore(draft);
    const set = React.useMemo(() => TRIGGERS[props.scene].length === 0 ? null : ({ automationId: 'set', revision: 1, enabled: true, health: 'available',
        project: WHERE, target: { kind: 'workflow', ref: account ? REF : FILE }, triggers: TRIGGERS[props.scene] }) as unknown as WorkflowTriggerSetV1,
    [account, props.scene]);
    const [triggers, setTriggers] = React.useState<WorkflowTriggerDraft>(EMPTY_WORKFLOW_TRIGGER_DRAFT);
    const [view, setView] = React.useState<WorkflowEditorView>('steps');
    const section = { testIDPrefix: 'workflow-editor', set, draft: triggers, onChangeDraft: setTriggers, status: 'ready', onRetry: () => {},
        whereTarget: WHERE, whereSummary: null, inputs: [], definitionSource: draftStore, ...(account ? {} : { startContext: START_CONTEXT }) } as const;
    return (
        <WorkflowEditorBody draftStore={draftStore} onChange={setDraft as never} machineName="MacBook Pro" projectTarget={WHERE}
            projectMachines={[MACHINE]} composerScope={{ kind: 'machine', machineId: MACHINE.id }}
            selectedBlockId={null} onSelectBlock={() => {}} onCustomizeBlock={() => {}} view={view} onChangeView={setView}
            onSave={() => {}} onRunNow={() => {}} triggersSummary={formatTriggerSetSentence(projectWorkflowTriggerRows(set, triggers).map(row => ({ ...row.trigger, enabled: row.enabled })))}
            {...(account ? { onChangeProjectTarget: () => {} } : { repositoryWorkflowRef: FILE, repositoryBranch: 'main',
                headerMeta: [{ key: 'machine', text: 'MacBook Pro' }, { key: 'repository', text: '~/shop · main · .happier/workflows/shop-tests.yaml' }],
                reviewNotice: <SurfaceStateCard size="line" kind="success" title={t('workflows.destination.repository.trusted')} accessibilitySemantics="status" />,
                menuActions: [{ id: 'withdraw-approval', title: t('workflows.destination.repository.withdrawApproval'), onSelect: () => {} }] })}
            triggersSection={<WorkflowTriggerSection {...section} />}
            triggersSentence={<WorkflowTriggerSection {...section} presentation="sentence" />} />
    );
}
