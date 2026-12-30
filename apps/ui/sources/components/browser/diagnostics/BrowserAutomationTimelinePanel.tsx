import * as React from 'react';
import { View } from 'react-native';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { BrowserAutomationTimelineEntryV1 } from '@happier-dev/protocol/browser/automation/v1';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import { browserDiagnosticsPanelStyles as styles, DiagnosticsRow, formatClockTime } from './BrowserDiagnosticsFamilyPanel';

type AutomationTimelineEntry = Pick<BrowserAutomationTimelineEntryV1, 'timelineEntryId' | 'actionKind' | 'status' | 'queuedAtMs'>;
type AutomationTimelineReadResult =
    | Readonly<{ ok: true; entries: readonly AutomationTimelineEntry[] }>
    | Extract<ActionExecuteResult, { ok: false }>;

export type ReadBrowserAutomationTimeline = (
    view: Readonly<{ browserSessionId: string; viewId: string }>,
) => Promise<AutomationTimelineReadResult>;

export function BrowserAutomationTimelinePanel(props: Readonly<{
    browserSessionId: string;
    viewId: string;
    read: ReadBrowserAutomationTimeline;
    testID: string;
}>): React.ReactElement {
    const { browserSessionId, viewId, read } = props;
    const [result, setResult] = React.useState<AutomationTimelineReadResult | null>(null);
    const [refresh, requestRefresh] = React.useReducer((revision: number) => revision + 1, 0);
    React.useEffect(() => {
        let active = true;
        void read({ browserSessionId, viewId }).then(
            value => { if (active) setResult(value); },
            () => { if (active) setResult({ ok: false, error: 'action_not_admitted', errorCode: 'action_not_admitted' }); },
        );
        return () => { active = false; };
    }, [browserSessionId, viewId, read, refresh]);

    const refreshLabel = t(result?.ok === false ? 'common.retry' : 'common.refresh');
    const onRefresh = () => {
        setResult(null);
        requestRefresh();
    };
    return (
        <View style={styles.familySection}>
            {result ? (
                <View style={styles.inset}>
                    <IconButton testID={`${props.testID}-refresh`} iconName="arrows-clockwise" size={30}
                        accessibilityLabel={refreshLabel} tooltip={refreshLabel} onPress={onRefresh} />
                </View>
            ) : null}
            {result === null ? (
                <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />
            ) : !result.ok ? (
                <SurfaceStateCard kind="unavailable" size="line"
                    title={presentActionExecutionFailure(result, t('common.requestFailed'), { closedCodesOnly: true }).reason}
                    diagnosticCode={result.errorCode} />
            ) : result.entries.length === 0 ? (
                <View style={styles.inset}>
                    <Text style={styles.stateLine}>{t('browserDiagnostics.host.devtools.empty')}</Text>
                </View>
            ) : result.entries.map(entry => (
                <DiagnosticsRow key={entry.timelineEntryId} testID={`${props.testID}-${entry.timelineEntryId}`}
                    subject={`${t(`browserShell.devtools.automation.action.${entry.actionKind}`)} · ${t(`browserShell.devtools.automation.status.${entry.status}`)}`}
                    tone={entry.status === 'failed' ? 'danger' : 'neutral'}
                    meta={[{ text: formatClockTime(entry.queuedAtMs) }]} />
            ))}
        </View>
    );
}
