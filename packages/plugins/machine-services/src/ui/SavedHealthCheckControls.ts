import { createElement as h, useState, type ReactElement } from 'react';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1,
    type HealthCheckKindCatalogV1, type HealthCheckResultV1, type HealthCheckSetupInputV1,
    type HealthCheckSubjectV1 } from '@happier-dev/plugin-sdk';
import { Action, Button, Field, Row, Select, Stack, Text, projectPluginActionRejectionV1,
    usePluginHostApi, usePluginTranslation, type PluginActionExecution } from '@happier-dev/plugin-ui';
import { runSavedHealthCheck } from '../savedHealthCheckRun.js';

type Check = HealthCheckSetupInputV1['checks'][number];
const K = 'machineServices.healthSetup.saved';

/** Finite, person-requested runs use exactly the Action declared by the saved kind. */
export function SavedHealthCheckControls(props: Readonly<{ subject: HealthCheckSubjectV1; check: Check;
    checks: readonly Check[]; onSelect: (checkId: string) => void; signal: AbortSignal }>): ReactElement {
    const t = usePluginTranslation();
    const host = usePluginHostApi();
    const [catalog, setCatalog] = useState<HealthCheckKindCatalogV1 | null>(null);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<Readonly<{ checkId: string; execution: PluginActionExecution }> | null>(null);
    const [settled, setSettled] = useState<Readonly<{ checkId: string; result: HealthCheckResultV1 }> | null>(null);
    const { check } = props;
    const result = settled?.checkId === check.checkId ? settled.result : null;
    const status = result?.status;
    const heartbeat = check.kind.pluginId === HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 && check.kind.localId === 'heartbeat';
    // The finite heartbeat owner decides age and first-ping state. Present its
    // status without another clock, receipt read or liveness classifier here.
    const statusText = heartbeat && status === 'unknown' && result?.cause?.reason === 'waiting_for_first_ping'
        ? t(`${K}.heartbeat.waiting`, 'Waiting for first ping')
        : heartbeat && status === 'down' ? t(`${K}.heartbeat.late`, 'Heartbeat late')
        : heartbeat && status === 'up' ? t(`${K}.heartbeat.current`, 'Receiving pings')
        : status === 'up' ? t(`${K}.up`, 'Up') : status === 'down' ? t(`${K}.down`, 'Down')
        : status === 'degraded' ? t(`${K}.degraded`, 'Degraded') : t(`${K}.unknown`, 'Unknown');
    return h(Stack, { gap: 'small', testID: 'health-saved-checks' },
        h(Field, { label: t(`${K}.check`, 'Saved check') }, h(Select, { label: t(`${K}.check`, 'Saved check'),
            value: check.checkId, presentation: 'field', options: props.checks.map(item => ({ value: item.checkId,
                label: item.checkId })), onChange: value => { if (typeof value === 'string') { props.onSelect(value); setFailure(null); } } })),
        result ? h(Text, { value: statusText, tone: status === 'up' ? 'success' : status === 'down' ? 'danger' : 'secondary' }) : null,
        failure?.checkId === check.checkId ? h(Action.Failure, { execution: failure.execution }) : null,
        h(Row, { justify: 'flex-end' }, h(Button, { title: t(`${K}.run`, 'Check now'), busy, disabled: busy,
            onPress: async () => {
                setBusy(true);
                setFailure(null);
                try {
                    const { catalog: kinds, result } = await runSavedHealthCheck({ subject: props.subject, check,
                        signal: props.signal, catalog }, (action, input, options) => host.executeAction(action, input, options));
                    if (props.signal.aborted) return;
                    setCatalog(kinds);
                    setSettled({ checkId: check.checkId, result });
                } catch (error) {
                    if (!props.signal.aborted) setFailure({ checkId: check.checkId, execution: projectPluginActionRejectionV1(error, t) });
                } finally { if (!props.signal.aborted) setBusy(false); }
            } })));
}
