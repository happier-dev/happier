import * as React from 'react';
import { View } from 'react-native';

import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { CheckDiscussionGroup } from '@/components/workflows/checks/CheckDiscussionRows';
import { ASKED_FIELDS } from '@/components/workflows/checks/discussionCheck';
import { DiscussionCheckForm, type AskedQuestionsRead, type DiscussionCheckSheetProps } from '@/components/workflows/checks/DiscussionCheckSheet';
import { buildDiscussionListCheckWrite, defaultCheckSchedule, type CheckDraftValue, type DiscussionListCheckSource } from '@/components/workflows/checks/viewCheck';
import { VIEW_CHECK_SHEET } from '@/components/workflows/checks/ViewCheckSheet';
import { Modal } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

const n = 'projects.deployments.monitoring.metric' as const;
const DISCUSSION = { id: '018f768d-7a8a-7aa0-8d11-111111111111', title: 'Spring market' };
const HOUR = 3_600_000;
const asked = (id: string, hours: number, open: boolean) => ({ id, authorId: id, at: Date.now() - hours * HOUR, open });
const QUESTIONS: Readonly<Record<string, AskedQuestionsRead>> = {
    'discussion-none': [asked('Mia', 60, false)], 'discussion-reading': 'loading', 'discussion-failed': 'failed',
};
const WAITING: AskedQuestionsRead = [asked('Mia', 4, true), asked('Jonas', 26, true), asked('Ella', 27, false), asked('Noah', 100, true), asked('Lea', 101, false), asked('Tom', 102, false),
    asked('Lea 2', 150, false), asked('Mia 2', 196, true), asked('Jonas 2', 220, false), asked('Ella 2', 221, false), asked('Noah 2', 290, false)];
const DISCUSSION_SOURCE = { kind: 'discussion_list', discussionId: DISCUSSION.id, askedRequestFields: [...ASKED_FIELDS], change: 'new' } satisfies DiscussionListCheckSource;
const DISCUSSION_VALUE = { title: 'Somebody asked you', message: { kind: 'text', document: { text: 'In Spring market', references: [] }, input: [] }, sendTo: [], when: defaultCheckSchedule('hour') } satisfies CheckDraftValue;
const DISCUSSION_WRITE = buildDiscussionListCheckWrite(DISCUSSION_SOURCE, DISCUSSION_VALUE, 'specimen');
if (!DISCUSSION_WRITE.ready) throw new Error('discussion_check_specimen_write_unavailable');
const DISCUSSION_TRIGGER_ID = AutomationTriggerIdSchema.parse('specimen');
const SAVED = {
    set: WorkflowTriggerSetV1Schema.parse({ automationId: 'specimen', revision: 1, enabled: true, health: 'available', name: DISCUSSION.title,
        target: DISCUSSION_WRITE.write.target, project: DISCUSSION_WRITE.write.project,
        triggers: [{ ...DISCUSSION_WRITE.write.trigger, id: DISCUSSION_TRIGGER_ID, revision: 1, createdAt: 0, updatedAt: 0, nextRunAt: null, triggerDefinitionEnvelope: null }] }),
    check: { source: DISCUSSION_SOURCE, machineId: 'specimen', triggerId: DISCUSSION_TRIGGER_ID, value: DISCUSSION_VALUE },
} satisfies DiscussionCheckSheetProps['existing'];

/** Dev-only: the questions of a Discussion, chosen (`discussion-pick`) and checked (`discussion`, `-none`, `-reading`, `-failed`, `-saved`). Nothing here is saved. */
function Window({ scene, ...modal }: Readonly<{ scene: string }> & CustomModalInjectedProps) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const gutter = useFlowSheetGutterPx();
    const { setChrome } = modal;
    const picks = scene === 'discussion-pick';
    React.useEffect(() => { if (picks) setChrome?.({ kind: 'card', header: 'question', screenKey: 'pick', title: t(`${n}.pickTitle`) }); }, [picks, setChrome]);
    if (picks) return <View style={{ paddingHorizontal: gutter, paddingBottom: gutter }}>
        <CheckDiscussionGroup discussions={[DISCUSSION, { id: 'glaze', title: 'New glazes' }]} onPick={() => {}} />
    </View>;
    return lifetime && <DiscussionCheckForm {...modal} discussion={DISCUSSION} existing={scene === 'discussion-saved' ? SAVED : undefined} lifetime={lifetime}
        questions={QUESTIONS[scene] ?? WAITING} retry={() => {}} nameOf={id => id} />;
}

export function DiscussionCheckSpecimen({ scene }: Readonly<{ scene: string }>) {
    React.useEffect(() => {
        const id = Modal.show({ component: Window, ...VIEW_CHECK_SHEET, props: { scene } });
        return () => Modal.hide(id);
    }, [scene]);
    return <View />;
}
