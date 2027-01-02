import * as React from 'react';
import { View } from 'react-native';

import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { buildScriptCheckWrite } from '@/components/workflows/checks/scriptCheck';
import { SessionGoalScriptReadingLine } from '@/components/sessions/workState/SessionGoalScriptConditions';
import { CheckScriptItem } from '@/components/workflows/checks/CheckScriptRows';
import { CheckSourceGroup } from '@/components/workflows/checks/CheckSourceRows';
import { ScriptCheckSheet } from '@/components/workflows/checks/ScriptCheckSheet';
import { createCheckLookStep } from '@/components/workflows/checks/useCheckEdit';
import { AT_ONCE, buildCheckMessage, defaultCheckSchedule, type ViewCheckValue } from '@/components/workflows/checks/viewCheck';
import { VIEW_CHECK_SHEET } from '@/components/workflows/checks/ViewCheckSheet';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Modal } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

const n = 'projects.deployments.monitoring.metric' as const;
const KILN = { measure: 'Kiln temperature', unit: '°C', subject: 'kiln' };
const SOURCE = { workspace: { serverId: 'specimen', workspaceId: 'shop', machineId: 'specimen', rootPath: '/shop' }, name: 'kiln', expectedReading: KILN };
const SCRIPT_VALUE = { side: 'above', limit: 1300, care: AT_ONCE, when: defaultCheckSchedule('hour'),
    title: '', message: buildCheckMessage(value => value, KILN.measure), sendTo: [] } satisfies ViewCheckValue;
const SCRIPT_WRITE = buildScriptCheckWrite(SOURCE, SCRIPT_VALUE, 'specimen');
if (!SCRIPT_WRITE.ready) throw new Error('script_check_specimen_write_unavailable');
const SCRIPT_TRIGGER_ID = AutomationTriggerIdSchema.parse('specimen');
const SAVED = {
    set: WorkflowTriggerSetV1Schema.parse({ automationId: 'specimen', revision: 1, enabled: true, health: 'available',
        target: SCRIPT_WRITE.write.target, project: SCRIPT_WRITE.write.project,
        triggers: [{ ...SCRIPT_WRITE.write.trigger, id: SCRIPT_TRIGGER_ID, revision: 1, createdAt: 0, updatedAt: 0, nextRunAt: null, triggerDefinitionEnvelope: null }] }),
    check: { source: SOURCE, machineId: 'specimen', triggerId: SCRIPT_TRIGGER_ID, value: SCRIPT_VALUE },
} satisfies React.ComponentProps<typeof ScriptCheckSheet>['existing'];
/** One that also asks an Agent about each crossing. */
const SAVED_LOOK = { ...SAVED, check: { ...SAVED.check, value: { ...SCRIPT_VALUE, investigation: { name: KILN.measure, step: { ...createCheckLookStep(KILN.measure),
    execution: { permissionMode: 'read-only' as const, agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } } } } } } satisfies React.ComponentProps<typeof ScriptCheckSheet>['existing'];
const SCRIPTS = [{ name: 'kiln', last: 24 }, { name: 'shelf', last: null }];

/** Dev-only: a number a project's script reports, chosen (`script-pick`, `-reading`, `-refused`, `-search`) and checked (`script`, `script-saved`, `script-look`). */
function Window({ scene, ...modal }: Readonly<{ scene: string }> & CustomModalInjectedProps) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const gutter = useFlowSheetGutterPx();
    const { setChrome } = modal;
    const picks = scene.startsWith('script-pick');
    const [query, setQuery] = React.useState(scene === 'script-pick-search' ? 'sh' : '');
    const once = React.useMemo(() => ({ at: Date.now(), reading: { kind: 'value' as const, ...KILN, value: 24, coverage: 'complete' as const,
        period: { from: Date.now() - 60_000, to: Date.now() } } }), []);
    React.useEffect(() => { if (picks) setChrome?.({ kind: 'card', header: 'question', screenKey: 'pick', title: t(`${n}.pickTitle`) }); }, [picks, setChrome]);
    if (!picks) return lifetime && <ScriptCheckSheet {...modal} source={SOURCE} existing={scene === 'script-saved' ? SAVED : scene === 'script-look' ? SAVED_LOOK : undefined} once={once} lifetime={lifetime} />;
    const state = scene === 'script-pick-reading' ? { kind: 'reading' as const }
        : scene === 'script-pick-refused' ? { kind: 'problem' as const, reason: t('goalControl.conditions.scriptFailed') } : null;
    return <View style={{ paddingHorizontal: gutter, paddingBottom: gutter, gap: 12 }}>
        <CompactSearchField value={query} onChangeText={setQuery} placeholder={t(`${n}.pickSearch`)} />
        <CheckSourceGroup title={t(`${n}.pickScripts`)}>
            {SCRIPTS.filter(({ name }) => name.includes(query)).map(({ name, last }) => <CheckScriptItem key={name} name={name} project="Little Kiln shop" computer="Shop computer"
                last={last === null ? null : { value: last, unit: '°C', at: once.at }} onPress={() => {}}
                below={state && name === 'kiln' ? <SessionGoalScriptReadingLine disabled={false} onRead={() => {}} onOpenScripts={() => {}} state={state} /> : null} />)}
        </CheckSourceGroup>
    </View>;
}

export function ScriptCheckSpecimen({ scene }: Readonly<{ scene: string }>) {
    React.useEffect(() => {
        const id = Modal.show({ component: Window, ...VIEW_CHECK_SHEET, props: { scene } });
        return () => Modal.hide(id);
    }, [scene]);
    return <View />;
}
