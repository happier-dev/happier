import { createElement as h, useEffect, useState, type ReactElement } from 'react';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HEALTH_CHECK_KINDS_V1, isHealthCheckLoopbackRefusedV1 } from '@happier-dev/plugin-sdk';
import { Banner, Stack, Text, usePluginTheme, usePluginTranslation } from '@happier-dev/plugin-ui';
import { EMPTY, K, KINDS, checkFieldParts, configFor, heartbeatFields, probeFields, readCheckDraft, readSavedCheckDraft, type Check, type Draft } from './healthCheckFields.js';

const HOME_KINDS = new Set<Draft['kind']>(HEALTH_CHECK_KINDS_V1);
/** The Home looks twice before it calls a failure one, so the form never offers the first. A missed ping is one already. */
const confirms = (draft: Draft): boolean => draft.kind !== 'heartbeat';
const confirmed = (draft: Draft): Draft => confirms(draft) ? { ...draft,
    consecutiveFailuresBeforeAlerting: Math.max(2, draft.consecutiveFailuresBeforeAlerting) } : draft;
const kinds = KINDS.filter(kind => HOME_KINDS.has(kind.id));

function toCheck(draft: Draft, saved?: Check): Omit<Check, 'config'> & Readonly<{ config: unknown }> {
    const name = draft.name.trim();
    return {
        checkId: draft.kind, ...(name ? { name } : {}),
        kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: draft.kind },
        binding: { kind: 'healthCheck' }, config: configFor(draft, saved?.config),
        periodMs: draft.periodMs, consecutiveFailuresBeforeAlerting: draft.consecutiveFailuresBeforeAlerting,
    };
}

/** Only the Machine an address belongs to can open its own loopback; the Home is never that Machine. */
function refusesLoopback(draft: Draft): boolean {
    return isHealthCheckLoopbackRefusedV1({ subject: { kind: 'machineService', machineId: 'service', serviceId: 'service' },
        observerMachineId: 'home', kindLocalId: draft.kind, config: configFor(draft) });
}

/**
 * The same check fields Health setup shows, for a check the Home runs with no Machine behind it. It holds what is typed
 * and hands each edit to the host, which owns the save; `null` while the address is one the Home cannot reach. What
 * the person brought along from a Machine's form counts as typed, so it is handed over as the form opens.
 */
export function HomeHealthCheckFields(props: Readonly<{
    /** What the person already typed for a Machine, when they moved the form here. */
    initialDraft?: unknown;
    /** The check the Home already runs, to change it. Its kind stays, and its name is its Workflow's. */
    savedCheck?: Check;
    hostHint: string;
    /** What the Home can read of a check that has no address, where the person should know. */
    heartbeatHint?: string;
    onChange: (check: ReturnType<typeof toCheck> | null) => void;
}>): ReactElement {
    const t = usePluginTranslation();
    const theme = usePluginTheme();
    const [moreOpen, setMoreOpen] = useState(false);
    const [typed, setTyped] = useState<Draft>(() => {
        const carried = props.savedCheck ? readSavedCheckDraft(props.savedCheck, undefined) : readCheckDraft(props.initialDraft);
        return carried && !carried.contributedKind && HOME_KINDS.has(carried.kind) ? { ...carried, keyword: '' } : EMPTY;
    });
    const draft = confirmed(typed);
    const report = (next: Draft) => props.onChange(refusesLoopback(next) ? null : toCheck(next, props.savedCheck));
    useEffect(() => { if (props.initialDraft !== undefined && typed !== EMPTY) report(draft); }, []);
    const set = (patch: Partial<Draft>) => {
        const typedNext = { ...typed, ...patch };
        setTyped(typedNext);
        report(confirmed(typedNext));
    };
    const refusal = refusesLoopback(draft) ? h(Banner, { key: 'loopback', tone: 'warning', testID: 'health-setup-loopback-refused',
        title: t(`${K}.loopback.refused.title`, 'This address means the Machine running the check'),
        description: t(`${K}.loopback.refused.description`,
            'A check from another Machine would connect to itself, not to this service. Run the check on the service’s own Machine, or enter an address other Machines can reach.') })
        : h(Text, { key: 'reach', value: props.hostHint, tone: 'secondary' });
    const parts = checkFieldParts({ draft, set, t, theme, kinds, editingCheck: props.savedCheck !== undefined, moreOpen, setMoreOpen,
        ...(confirms(draft) ? { confirmsFailure: true } : {}) });
    return h(Stack, { gap: 'large', testID: 'home-health-check-fields' },
        ...(draft.kind === 'heartbeat' ? [...heartbeatFields({ ...parts, editNameField: null, draft, set, t }),
            props.heartbeatHint ? h(Text, { key: 'reads', value: props.heartbeatHint, tone: 'secondary' }) : null]
            : probeFields({ ...parts, editNameField: null, draft, set, t, refusal, keyword: false })));
}
