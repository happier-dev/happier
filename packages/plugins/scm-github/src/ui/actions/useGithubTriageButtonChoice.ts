import { useCallback, useEffect, useRef, useState } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { usePluginHostReadiness, usePluginSurfaceActivity } from '@happier-dev/plugin-ui/hostApi';
import { readTriageSessionHandoffChoicesV1, settleTriageSessionHandoffV1, TRIAGE_SESSION_HANDOFF_ACTION_REF_V1 } from '@happier-dev/triage-sources/runtime';

type Host = Parameters<typeof readTriageSessionHandoffChoicesV1>[0];
type Choices = Awaited<ReturnType<typeof readTriageSessionHandoffChoicesV1>>;
type Choice = Extract<Choices, { kind: 'choices' }>['actions'][number];

export function useGithubTriageButtonChoiceV1(host: Host, signal: AbortSignal, enabled: boolean) {
    const readiness = usePluginHostReadiness();
    const { active } = usePluginSurfaceActivity();
    const mountedButtons = useRef(0);
    const [hasButton, setHasButton] = useState(false);
    const onButtonMount = useCallback(() => {
        if (++mountedButtons.current === 1) setHasButton(true);
        return () => { if (--mountedButtons.current === 0) setHasButton(false); };
    }, []);
    const canRead = enabled && hasButton && active && !readiness.pending && readiness.ready !== false;
    const [snapshot, setSnapshot] = useState<{ host: Host; signal: AbortSignal; choice: Choice | undefined }>();
    useEffect(() => {
        if (!canRead || signal.aborted) {
            setSnapshot(undefined);
            return;
        }
        const lifetime = new AbortController();
        const abort = () => lifetime.abort();
        signal.addEventListener('abort', abort, { once: true });
        void readTriageSessionHandoffChoicesV1(host, { button: true, signal: lifetime.signal }).then(offered => {
            if (lifetime.signal.aborted || offered.kind !== 'choices') return;
            setSnapshot({ host, signal, choice: offered.actions.find(action =>
                action.selection.configuredActionId === offered.defaultActionId) });
        }).catch(() => undefined);
        return () => { abort(); signal.removeEventListener('abort', abort); };
    }, [canRead, host, signal]);
    const choice = canRead && snapshot?.host === host && snapshot.signal === signal ? snapshot.choice : undefined;
    return { choice, onButtonMount: enabled ? onButtonMount : undefined };
}

function isJsonRecord(value: JsonValue | void): value is Readonly<Record<string, JsonValue>> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function jsonRecord(value: JsonValue | void) {
    return isJsonRecord(value) ? value : undefined;
}

/** Carry an owner's prepared retry on the same button press target. */
export function useGithubTriageHandoffHostV1(host: Host, signal: AbortSignal) {
    const retained = useRef<{ host: Host; signal: AbortSignal; key: string; input: JsonValue; recovery: JsonValue } | undefined>(undefined);
    return useCallback(async (key: string, press: (activeHost: Host) => Promise<JsonValue | void>) => {
        const previous = retained.current;
        if (previous?.host === host && previous.signal === signal && previous.key === key) {
            const outcome = await host.executeAction(TRIAGE_SESSION_HANDOFF_ACTION_REF_V1,
                { ...jsonRecord(previous.input), resumeStart: previous.recovery }, { signal });
            save(previous.input, outcome);
            return settleTriageSessionHandoffV1(outcome);
        }
        return press({
            async executeAction(ref, input, options) {
                const outcome = await host.executeAction(ref, input, options);
                if (ref === TRIAGE_SESSION_HANDOFF_ACTION_REF_V1) save(input, outcome);
                return outcome;
            },
        });

        function save(input: JsonValue, outcome: JsonValue | void) {
            if (signal.aborted) return;
            const outer = jsonRecord(outcome);
            const result = jsonRecord(outer?.ok === true ? outer.result : outcome);
            const handoff = jsonRecord(result?.handoff);
            if (handoff?.kind === 'unavailable' && result?.recovery != null) {
                retained.current = { host, signal, key, input, recovery: result.recovery };
            } else if (retained.current === previous) {
                retained.current = undefined;
            }
        }
    }, [host, signal]);
}
