import * as React from 'react';
import { View } from 'react-native';

import { SessionGoalScriptReadingLine } from '@/components/sessions/workState/SessionGoalScriptConditions';
import { CheckScriptItem } from '@/components/workflows/checks/CheckScriptRows';
import { ScriptCheckSheet } from '@/components/workflows/checks/ScriptCheckSheet';
import { VIEW_CHECK_SHEET } from '@/components/workflows/checks/ViewCheckSheet';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Modal } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

const n = 'projects.deployments.monitoring.metric' as const;
const KILN = { measure: 'Kiln temperature', unit: '°C', subject: 'kiln' };
const SOURCE = { workspace: { serverId: 'specimen', workspaceId: 'shop', machineId: 'specimen', rootPath: '/shop' }, name: 'kiln', expectedReading: KILN };

/** Dev-only: a number a project's script reports, chosen (`script-pick`, `script-pick-reading`, `script-pick-refused`) and checked (`script`). */
function Window({ scene, ...modal }: Readonly<{ scene: string }> & CustomModalInjectedProps) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const gutter = useFlowSheetGutterPx();
    const { setChrome } = modal;
    const picks = scene !== 'script';
    const once = React.useMemo(() => ({ at: Date.now(), reading: { kind: 'value' as const, ...KILN, value: 24, coverage: 'complete' as const,
        period: { from: Date.now() - 60_000, to: Date.now() } } }), []);
    React.useEffect(() => { if (picks) setChrome?.({ kind: 'card', header: 'question', screenKey: 'pick', title: t(`${n}.pickTitle`) }); }, [picks, setChrome]);
    if (!picks) return lifetime && <ScriptCheckSheet {...modal} source={SOURCE} once={once} lifetime={lifetime} />;
    return <View style={{ paddingHorizontal: gutter, paddingBottom: gutter }}>
        <ItemGroup title={t(`${n}.pickScripts`)} surface="sheet" constrainToContentWidth={false}>
            <CheckScriptItem name="kiln" project="Little Kiln shop" computer="Shop computer" last={{ value: 24, unit: '°C', at: once.at }} onPress={() => {}} />
            {scene === 'script-pick' ? null : <SessionGoalScriptReadingLine disabled={false} onRead={() => {}} onOpenScripts={() => {}}
                state={scene === 'script-pick-reading' ? { kind: 'reading' } : { kind: 'problem', reason: t('goalControl.conditions.scriptFailed') }} />}
            <CheckScriptItem name="shelf" project="Little Kiln shop" computer="Shop computer" last={null} onPress={() => {}} />
        </ItemGroup>
    </View>;
}

export function ScriptCheckSpecimen({ scene }: Readonly<{ scene: string }>) {
    React.useEffect(() => {
        const id = Modal.show({ component: Window, ...VIEW_CHECK_SHEET, props: { scene } });
        return () => Modal.hide(id);
    }, [scene]);
    return <View />;
}
