import * as React from 'react';
import { THEME_ACTION_IDS } from '@happier-dev/protocol/actions/themeActionIdsV1';
import type { ThemeProfileMode, ThemeReference } from '@/theme/profiles/themeProfileTypes';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ThemeDevicePickerRow, ThemeDevicePickerViewProps } from './themeDevicePickerViewTypes';
import type { ThemeUiActionExecute } from './useThemeActionExecution';
export type ThemeDeviceOutcome = Pick<ThemeDevicePickerRow, 'id' | 'label'> & Readonly<{
    outcome: Exclude<ThemeDevicePickerRow['outcome'], null | 'applying'>;
}>;

type ThemeDeviceOutcomes = readonly ThemeDeviceOutcome[];

export type ThemeDevicePickerInput = Readonly<{
    enabled: boolean;
    theme: Readonly<{ reference: ThemeReference | null; name: string; mode: ThemeProfileMode }>;
    currentClientId: string;
    onDismiss: () => void;
    outcomes?: readonly [ThemeDeviceOutcomes, React.Dispatch<React.SetStateAction<ThemeDeviceOutcomes>>];
}>;

/** One discovery per open or explicit retry; no device history, polling or library writes. */
export function useThemeDevicePicker(input: ThemeDevicePickerInput, execute: ThemeUiActionExecute): ThemeDevicePickerViewProps {
    const [state, setState] = React.useState<ThemeDevicePickerViewProps['state']>('loading');
    const [failure, setFailure] = React.useState<unknown>(null);
    const [rows, setRows] = React.useState<readonly ThemeDevicePickerRow[]>([]);
    const [dispatching, setDispatching] = React.useState(false);
    const [retry, setRetry] = React.useState(0);
    const localOutcomes = React.useState<ThemeDeviceOutcomes>([]);
    const [outcomes, setOutcomes] = input.outcomes ?? localOutcomes;
    const settled = React.useMemo(() => new Map(outcomes.map(result => [result.id, result.outcome])), [outcomes]);
    const visibleRows = React.useMemo(() => rows.map(row => {
        const outcome = row.outcome ?? settled.get(row.id) ?? null;
        return outcome === row.outcome ? row : { ...row, outcome };
    }), [rows, settled]);
    React.useEffect(() => {
        if (!input.enabled) return;
        const controller = new AbortController();
        setState('loading');
        void execute(THEME_ACTION_IDS.list, { includeDevices: true }, { signal: controller.signal }).then(result => {
            if (controller.signal.aborted) return;
            if (!result.devices) { setState('error'); return; }
            setRows(result.devices.map(candidate => ({ id: candidate.id, label: candidate.deviceLabel,
                computer: candidate.state?.computer ?? false, current: candidate.id === input.currentClientId,
                checked: candidate.id !== input.currentClientId, outcome: null })).sort((left, right) => Number(right.current) - Number(left.current)));
            setState('ready');
        }).catch(error => {
            if (controller.signal.aborted) return;
            setFailure(error);
            setState('error');
        });
        return () => controller.abort();
    }, [execute, input.enabled, input.currentClientId, retry]);
    const onToggle = React.useCallback((id: string) => {
        if (dispatching || settled.get(id) === 'applied') return;
        setRows(previous => previous.map(row => row.id === id && !row.current
            ? { ...row, checked: !row.checked } : row));
    }, [dispatching, settled]);
    const onUse = React.useCallback(() => {
        if (dispatching) return;
        const targets = visibleRows.filter(row => row.checked && !row.current && row.outcome !== 'applied');
        if (!targets.length) return;
        const targetIds = new Set(targets.map(row => row.id));
        setDispatching(true);
        setRows(previous => previous.map(row => targetIds.has(row.id) ? { ...row, outcome: 'applying' } : row));
        void Promise.all(targets.map(async row => {
            let outcome: 'applied' | 'disconnected' | 'failed';
            try {
                await execute(THEME_ACTION_IDS.apply, { ref: input.theme.reference, mode: input.theme.mode, clientId: row.id });
                outcome = 'applied';
            } catch (error) {
                outcome = readActionErrorCodeV1(error) === 'client_not_connected' ? 'disconnected' : 'failed';
            }
            return { id: row.id, label: row.label, outcome };
        })).then(results => {
            setOutcomes(previous => {
                const byId = new Map(previous.map(result => [result.id, result]));
                for (const result of results) byId.set(result.id, result);
                return Array.from(byId.values());
            });
            setRows(previous => previous.map(row => row.outcome === 'applying' ? { ...row, outcome: null } : row));
        }).finally(() => setDispatching(false));
    }, [dispatching, visibleRows, execute, input.theme, setOutcomes]);
    return { themeName: input.theme.name, mode: input.theme.mode, state, failure, rows: visibleRows, dispatching,
        onToggle, onUse, onRetry: () => setRetry(value => value + 1), onDismiss: input.onDismiss };
}
