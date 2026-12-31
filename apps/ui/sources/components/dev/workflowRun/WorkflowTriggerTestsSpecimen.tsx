import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import * as React from 'react';

import { firstMonthlySpendingLimit } from '@/components/sessions/stayInCharge/spendingLimitTerms';
import { useControlledWorkflowEditorDraftStore } from '@/components/workflows/editor/workflowEditorDraftStore';
import { WorkflowEditorBody, type WorkflowEditorView } from '@/components/workflows/screens/WorkflowEditorBody';
import { WorkflowTriggerSection } from '@/components/workflows/triggers/WorkflowTriggerSection';
import { EMPTY_WORKFLOW_TRIGGER_DRAFT, type WorkflowTriggerDraft } from '@/components/workflows/triggers/workflowTriggerDraft';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

const SCENES = ['nightly', 'limit', 'pullRequest', 'gone', 'test'] as const;
type Scene = (typeof SCENES)[number];
export const isWorkflowTriggerTestsScene = (scene: string | undefined): scene is Scene => SCENES.some(known => known === scene);

const REF = '11111111-1111-4111-8111-111111111111';
/** A test the App itself holds: a made-up one can't be read, and the card would say so. */
const TEST_REF = 'builtin:keep-going';
const NAMES = ['Sign up', 'Sign in', 'Search', 'Product page', 'Checkout', 'Order history', 'Profile', 'Address book', 'Gift cards'];
const MACHINE = createMachineFixture({ id: 'mac', metadata: createMachineMetadataFixture({ host: 'macbook-pro', displayName: 'MacBook Pro', homeDir: '/Users/sam' }) });
const WHERE = { machineId: MACHINE.id, directory: '/Users/sam/shop' };

const savedSet = (scene: Scene) => ({ automationId: 'set', revision: 1, enabled: true, health: 'available', project: WHERE,
    target: { kind: 'workflow', ref: REF, ...(scene === 'gone'
        ? { testSelection: { kind: 'exact', tests: [{ blockId: 't4' }, { blockId: 't1' }, { blockId: 'deleted' }] } } : {}) },
    triggers: [{ id: 'nightly', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, nextRunAt: null, triggerDefinitionEnvelope: null,
        kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 2 * * *', everyMs: null, timezone: null } }],
    ...(scene === 'limit' ? { context: { spendingLimits: { nightly: firstMonthlySpendingLimit('money_billed', -new Date().getTimezoneOffset()) } } } : {}) }) as unknown as WorkflowTriggerSetV1;
const PULL_REQUEST = { clientId: 'pr', trigger: { kind: 'pluginEvent', enabled: true, sourceInstanceId: 'shop', sourceConfig: {}, displayLabel: 'A pull request opens in acme/shop', observationTransport: { kind: 'durablePush', endpointMaterializationRef: { machineId: 'machine-1' } },
    eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-opened-v1' } } } as unknown as WorkflowTriggerDraft['adds'][number];

/** Dev-only: the editor of a suite whose triggers say which tests they run, and of a test with its files. No RPC is issued. */
export function WorkflowTriggerTestsSpecimen(props: Readonly<{ scene: Scene }>) {
    const [draft, setDraft] = React.useState(() => ({
        ...createWorkflowEditorDraft({ draftId: `trigger-tests-${props.scene}`, name: props.scene === 'test' ? 'Checkout' : 'Shop tests',
            ...(props.scene === 'test' ? {} : { blocks: NAMES.map((name, index) => ({ kind: 'workflow' as const, id: `t${index}`, name, workflowRef: TEST_REF, input: {} })) }) }),
        ...(props.scene === 'test' ? { purpose: 'test' as const, pathPatterns: ['apps/shop/checkout/**', 'packages/payments/**'] } : { purpose: 'suite' as const }),
    }));
    const draftStore = useControlledWorkflowEditorDraftStore(draft);
    const set = React.useMemo(() => savedSet(props.scene), [props.scene]);
    const [triggers, setTriggers] = React.useState<WorkflowTriggerDraft>(() => props.scene === 'pullRequest'
        ? { ...EMPTY_WORKFLOW_TRIGGER_DRAFT, adds: [PULL_REQUEST] } : EMPTY_WORKFLOW_TRIGGER_DRAFT);
    const [view, setView] = React.useState<WorkflowEditorView>('steps');
    const section = { testIDPrefix: 'workflow-editor', set, draft: triggers, onChangeDraft: setTriggers, status: 'ready', onRetry: () => {},
        whereTarget: WHERE, whereSummary: null, inputs: [], definitionSource: draftStore,
        ...(props.scene === 'limit' ? { workflowDefinitionId: REF } : {}) } as const;
    return (
        <WorkflowEditorBody draftStore={draftStore} onChange={setDraft as never} machineName="MacBook Pro" projectTarget={WHERE}
            projectMachines={[MACHINE]} onChangeProjectTarget={() => {}} composerScope={{ kind: 'machine', machineId: MACHINE.id }}
            selectedBlockId={null} onSelectBlock={() => {}} onCustomizeBlock={() => {}} view={view} onChangeView={setView}
            onSave={() => {}} onRunNow={() => {}} triggersSummary=""
            triggersSection={<WorkflowTriggerSection {...section} />}
            triggersSentence={<WorkflowTriggerSection {...section} presentation="sentence" />} />
    );
}
