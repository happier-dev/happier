import * as React from 'react';
import { View } from 'react-native';

import { SessionGoalScriptReadingLine } from '@/components/sessions/workState/SessionGoalScriptConditions';
import { CheckScriptItem } from '@/components/workflows/checks/CheckScriptRows';
import { CheckSourceGroup } from '@/components/workflows/checks/CheckSourceRows';
import { ScriptCheckSheet } from '@/components/workflows/checks/ScriptCheckSheet';
import { AT_ONCE, buildCheckMessage, defaultCheckSchedule } from '@/components/workflows/checks/viewCheck';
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
const SAVED = { set: { automationId: 'specimen', revision: 1, enabled: true, triggers: [{ id: 'specimen', enabled: true }] } as never,
    check: { source: SOURCE, machineId: 'specimen', triggerId: 'specimen', value: { side: 'above', limit: 1300, care: AT_ONCE, when: defaultCheckSchedule('hour'),
        title: '', message: buildCheckMessage(value => value, KILN.measure), sendTo: [] } } } satisfies React.ComponentProps<typeof ScriptCheckSheet>['existing'];
const SCRIPTS = [{ name: 'kiln', last: 24 }, { name: 'shelf', last: null }];

/** Dev-only: a number a project's script reports, chosen (`script-pick`, `-reading`, `-refused`, `-search`) and checked (`script`, `script-saved`). */
function Window({ scene, ...modal }: Readonly<{ scene: string }> & CustomModalInjectedProps) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const gutter = useFlowSheetGutterPx();
    const { setChrome } = modal;
    const picks = scene.startsWith('script-pick');
    const [query, setQuery] = React.useState(scene === 'script-pick-search' ? 'sh' : '');
    const once = React.useMemo(() => ({ at: Date.now(), reading: { kind: 'value' as const, ...KILN, value: 24, coverage: 'complete' as const,
        period: { from: Date.now() - 60_000, to: Date.now() } } }), []);
    React.useEffect(() => { if (picks) setChrome?.({ kind: 'card', header: 'question', screenKey: 'pick', title: t(`${n}.pickTitle`) }); }, [picks, setChrome]);
    if (!picks) return lifetime && <ScriptCheckSheet {...modal} source={SOURCE} existing={scene === 'script-saved' ? SAVED : undefined} once={once} lifetime={lifetime} />;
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
