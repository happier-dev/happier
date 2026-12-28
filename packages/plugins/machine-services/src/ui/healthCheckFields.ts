import { createElement as h, type ReactElement } from 'react';
import {
    HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, HealthCheckDnsConfigV1ProtocolSchema, HealthCheckKindCatalogV1ProtocolSchema,
    HealthCheckHeartbeatConfigV1ProtocolSchema, HealthCheckHttpConfigV1ProtocolSchema, HealthCheckTcpConfigV1ProtocolSchema, type HealthCheckKindCatalogV1, type HealthCheckKindV1, type HealthCheckSetupInputV1,
} from '@happier-dev/plugin-sdk';
import { compilePluginJsonSchema, type PluginJsonSchemaValidator } from '@happier-dev/plugin-sdk/manifest';
import {
    Column, Columns, CountedDisclosureItem, Field, HappierChoiceField, HappierFieldRow, Icon, Select, Stack, Text, TextField,
    usePluginTheme, usePluginTranslation, type IconName,
} from '@happier-dev/plugin-ui';
import { contributedConfigDraft, contributedConfigValue } from './contributedConfigFields.js';
import { isMonitorCheck, isMonitorKind, monitorDefinitions, monitorKinds, type MonitorKind } from '../monitorDefinitions.js';

/** What a check asks for, one owner for every form that adds one: on a Machine (Health setup) or on the Home. */
export type Translate = ReturnType<typeof usePluginTranslation>;
export type Check = HealthCheckSetupInputV1['checks'][number];
export type DomainCondition = Extract<Check['binding'], { kind: 'domain' }>['condition'];
export const K = 'machineServices.healthSetup';

/** One kind tile set; copy and marks follow the shared Add check sheet. */
export type SetupKind = HealthCheckKindV1 | MonitorKind;
export const KINDS: readonly Readonly<{ id: SetupKind; title: string; subtitle: string; icon: IconName }>[] = [
    { id: 'http', title: 'HTTP', subtitle: 'A page answers with a status or a word', icon: 'globe' },
    { id: 'tcp', title: 'TCP', subtitle: 'A port accepts connections', icon: 'link' },
    // Each kind its own mark, so a tile reads at a glance (PAGE-ACCEPT-176 R11-D2).
    { id: 'dns', title: 'DNS', subtitle: 'A name resolves to what you expect', icon: 'list' },
    { id: 'certificate', title: 'Certificate', subtitle: 'Valid, and renewing in time', icon: 'locked' },
    { id: 'heartbeat', title: 'Heartbeat', subtitle: 'Your job pings Happier on schedule', icon: 'heart' },
    ...monitorKinds.map(id => ({ id, title: monitorDefinitions[id].title, subtitle: monitorDefinitions[id].description,
        icon: id === 'uptime-kuma' ? 'pulse' as const : 'chart' as const })),
];
export const MINUTE = 60_000;
export const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'PTR', 'SRV', 'SOA', 'NAPTR', 'CAA'] as const;

export type Draft = Readonly<{
    kind: SetupKind; name: string; endpoint: string; expectStatus: string; keyword: string; host: string; port: string;
    hostname: string; recordType: (typeof RECORD_TYPES)[number]; expectedAnswer: string; graceMs: number;
    periodMs: number; consecutiveFailuresBeforeAlerting: number;
    contributedKind?: HealthCheckKindCatalogV1[number]; contributedValidator?: PluginJsonSchemaValidator;
    /** What the person entered in the installed kind's typed fields. */
    contributedDraft?: unknown;
    monitorId?: string; endpointGroup?: string; endpointName?: string;
    domainCondition?: DomainCondition;
}>;
export const EMPTY: Draft = { kind: 'http', name: '', endpoint: '', expectStatus: '200', keyword: '', host: '', port: '', hostname: '',
    recordType: 'A', expectedAnswer: '', graceMs: MINUTE, periodMs: MINUTE, consecutiveFailuresBeforeAlerting: 1 };

/** What a person typed so far, kept while the form moves to another place to check from. */
export function readCheckDraft(check: unknown): Draft | null {
    if (typeof check !== 'object' || check === null || Array.isArray(check)) return null;
    const record = check as Readonly<Record<string, unknown>>;
    const kind = KINDS.find(kind => kind.id === record.kind)?.id;
    const recordType = RECORD_TYPES.find(type => type === record.recordType);
    const restoredFields = Object.fromEntries(Object.entries(EMPTY).map(([key, fallback]) => [
        key, typeof record[key] === typeof fallback ? record[key] : fallback,
    ])) as typeof EMPTY;
    const contributed = HealthCheckKindCatalogV1ProtocolSchema.safeParse([record.contributedKind]);
    const contributedKind = contributed.success ? contributed.data[0] : undefined;
    return {
        ...restoredFields, kind: kind ?? EMPTY.kind, recordType: recordType ?? EMPTY.recordType,
        ...(typeof record.monitorId === 'string' ? { monitorId: record.monitorId } : {}),
        ...(typeof record.endpointGroup === 'string' ? { endpointGroup: record.endpointGroup } : {}),
        ...(typeof record.endpointName === 'string' ? { endpointName: record.endpointName } : {}),
        ...(contributedKind ? { contributedKind, contributedValidator: compilePluginJsonSchema(contributedKind.configSchema),
            contributedDraft: record.contributedDraft } : {}),
    };
}

/** The fields of an installed kind, from its own schema. */
export function contributedCheckDraft(kind: HealthCheckKindCatalogV1[number], config?: unknown) {
    return {
        contributedKind: kind,
        contributedValidator: compilePluginJsonSchema(kind.configSchema),
        contributedDraft: contributedConfigDraft(kind.configSchema, config),
    };
}

/** A saved check as the fields that edit it; null when this form cannot show it. */
export function readSavedCheckDraft(check: Check | undefined, kind: HealthCheckKindCatalogV1[number] | undefined): Draft | null {
    if (!check) return null;
    const cadence = {
        name: check.name ?? '',
        periodMs: check.periodMs,
        consecutiveFailuresBeforeAlerting: check.consecutiveFailuresBeforeAlerting,
        ...(check.binding.kind === 'domain' ? { domainCondition: check.binding.condition } : {}),
    };
    if (kind) return { ...EMPTY, ...cadence, ...contributedCheckDraft(kind, check.config) };
    if (check.kind.pluginId === HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1) {
        if (check.binding.kind !== 'healthCheck' && (check.kind.localId === 'http' || check.kind.localId === 'certificate')) {
            return { ...EMPTY, ...cadence, kind: check.kind.localId };
        }
        if (check.kind.localId === 'heartbeat') {
            const config = HealthCheckHeartbeatConfigV1ProtocolSchema.safeParse(check.config);
            return config.success ? { ...EMPTY, ...cadence, kind: 'heartbeat', graceMs: config.data.graceMs } : null;
        }
        if (check.kind.localId === 'http' || check.kind.localId === 'certificate') {
            const config = HealthCheckHttpConfigV1ProtocolSchema.safeParse(check.config);
            return config.success && 'endpoint' in config.data
                ? { ...EMPTY, ...cadence, kind: check.kind.localId, endpoint: config.data.endpoint,
                    expectStatus: String(config.data.expectStatus), keyword: config.data.keyword ?? '' }
                : null;
        }
        if (check.kind.localId === 'tcp') {
            const config = HealthCheckTcpConfigV1ProtocolSchema.safeParse(check.config);
            return config.success ? { ...EMPTY, ...cadence, kind: 'tcp', host: config.data.host, port: String(config.data.port) } : null;
        }
        if (check.kind.localId === 'dns') {
            const config = HealthCheckDnsConfigV1ProtocolSchema.safeParse(check.config);
            return config.success ? { ...EMPTY, ...cadence, kind: 'dns', hostname: config.data.hostname,
                recordType: config.data.recordType, expectedAnswer: config.data.expectedAnswer ?? '' } : null;
        }
    }
    if (!isMonitorCheck(check)) return null;
    if (check.kind.localId === 'uptime-kuma') {
        const config = monitorDefinitions['uptime-kuma'].configSchema.safeParse(check.config);
        return config.success ? { ...EMPTY, ...cadence, kind: 'uptime-kuma', monitorId: config.data.monitorId } : null;
    }
    const config = monitorDefinitions.gatus.configSchema.safeParse(check.config);
    return config.success ? { ...EMPTY, ...cadence, kind: 'gatus',
        endpointGroup: config.data.endpointGroup, endpointName: config.data.endpointName } : null;
}

export function configFor(draft: Draft, retainedMonitorConfig?: Check['config']): unknown {
    if (draft.contributedKind) return contributedConfigValue(draft.contributedKind.configSchema, draft.contributedDraft);
    if (isMonitorKind(draft.kind)) {
        const retained = retainedMonitorConfig !== null && typeof retainedMonitorConfig === 'object'
            && !Array.isArray(retainedMonitorConfig) ? retainedMonitorConfig : undefined;
        return draft.kind === 'uptime-kuma' ? { ...retained, monitorId: (draft.monitorId ?? '').trim() }
            : { ...retained, endpointGroup: draft.endpointGroup ?? '', endpointName: draft.endpointName ?? '' };
    }
    const optional = (key: string, value: string) => (value.trim() ? { [key]: value.trim() } : {});
    if (draft.kind === 'tcp') return { host: draft.host.trim(), port: Number(draft.port) };
    if (draft.kind === 'dns') return { hostname: draft.hostname.trim(), recordType: draft.recordType,
        ...optional('expectedAnswer', draft.expectedAnswer) };
    if (draft.kind === 'heartbeat') {
        const existing = HealthCheckHeartbeatConfigV1ProtocolSchema.safeParse(retainedMonitorConfig);
        return { ...(existing.success ? existing.data : {}), graceMs: draft.graceMs };
    }
    return { endpoint: draft.endpoint.trim(), expectStatus: Number(draft.expectStatus), ...optional('keyword', draft.keyword) };
}

/** Field problems come from the kind's own config schema; empty fields only keep Add check unavailable. */
export function fieldIssues(draft: Draft, text: Translate) {
    const http = !draft.contributedKind && (draft.kind === 'http' || draft.kind === 'certificate');
    const endpointValid = HealthCheckHttpConfigV1ProtocolSchema.safeParse({ endpoint: draft.endpoint.trim(), expectStatus: 200 }).success;
    const statusValid = !endpointValid || HealthCheckHttpConfigV1ProtocolSchema.safeParse(configFor(draft)).success;
    const portValid = HealthCheckTcpConfigV1ProtocolSchema.safeParse({ host: 'host', port: Number(draft.port) }).success;
    return {
        endpoint: http && draft.endpoint.trim() && !endpointValid
            ? text(`${K}.endpoint.invalid`, 'Enter an http:// or https:// address, without a user name or password.') : undefined,
        expectStatus: http && draft.expectStatus.trim() && !statusValid
            ? text(`${K}.expectStatus.invalid`, 'Use a status code from 100 to 599.') : undefined,
        port: draft.kind === 'tcp' && draft.port.trim() && !portValid
            ? text(`${K}.port.invalid`, 'Use a port from 1 to 65535.') : undefined,
    };
}

/** Two short related fields on one line (the shared flow field row); a kind select sits compact before its address. */
export function pair(key: string, start: ReactElement | null, end: ReactElement, proportion: 'even' | 'compactStart' = 'even') {
    return start ? h(HappierFieldRow, { key, proportion, children: [start, end] }) : end;
}

/** Equal columns that recompose to one on narrow widths (the shared Columns owner). */
export function columns(key: string, count: 2 | 3, ...cells: ReactElement[]) {
    return h(Columns, { key, columns: count, minColumnWidth: 180 }, ...cells.map((cell, index) => h(Column, { key: index }, cell)));
}

export function choice<T extends number>(
    label: string, value: T, options: readonly (readonly [T, string])[], onChange: (next: T) => void, testID: string,
) {
    return h(Field, { label },
        h(Select, { label, presentation: 'field', value, testID,
            options: options.map(([option, title]) => ({ value: option, label: title })),
            onChange: next => { if (typeof next === 'number') onChange(next as T); } }));
}

export function text(label: string, value: string, onChange: (next: string) => void, options: Readonly<{
    description?: string; issue?: string; placeholder?: string; monospace?: boolean; url?: boolean; numeric?: boolean;
    required?: boolean; testID: string;
}>) {
    return h(Field, { label, ...(options.description ? { description: options.description } : {}),
        ...(options.issue ? { issue: options.issue } : {}), required: options.required ?? true },
    h(TextField, { label, value, onChange, presentation: 'field', testID: options.testID,
        ...(options.placeholder ? { placeholder: options.placeholder } : {}),
        ...(options.monospace ? { monospace: true } : {}),
        ...(options.url ? { keyboardType: 'url' as const, autoCapitalize: 'none' as const, autoCorrect: false } : {}),
        ...(options.numeric ? { keyboardType: 'numeric' as const } : {}) }));
}

/** The controls every check form shares: how often, alert after, the kind, the name, and what waits under More settings. */
export function checkFieldParts(input: Readonly<{
    draft: Draft; set: (patch: Partial<Draft>) => void; t: Translate; theme: ReturnType<typeof usePluginTheme>;
    kinds: typeof KINDS; editingCheck: boolean; moreOpen: boolean; setMoreOpen: (open: boolean) => void; httpTitle?: string;
    /** The Home looks again before it calls a failure one. */
    confirmsFailure?: true;
}>) {
    const { draft, set, t, theme, editingCheck, moreOpen, setMoreOpen } = input;
    const minuteOptions = [
        [MINUTE, t(`${K}.duration.minute`, '1 minute')],
        [5 * MINUTE, t(`${K}.duration.fiveMinutes`, '5 minutes')],
        [15 * MINUTE, t(`${K}.duration.fifteenMinutes`, '15 minutes')],
    ] as const;
    const periodOptions = [...minuteOptions, [60 * MINUTE, t(`${K}.duration.hour`, '1 hour')]] as const;
    const consecutiveFailureLabel = (count: number) => t(`${K}.failures.consecutive`, '{count} failures in a row', { count });
    const thresholdOptions = [
        ...(input.confirmsFailure ? [] : [[1, t(`${K}.failures.first`, 'The first failure')] as const]),
        [2, consecutiveFailureLabel(2)],
        [3, consecutiveFailureLabel(3)],
        [5, t(`${K}.failures.five`, '5 failures in a row')],
    ] as const;
    const cadence = [
        choice(draft.kind === 'heartbeat' ? t(`${K}.every.heartbeat`, 'Expect a ping every') : t(`${K}.every`, 'Every'),
            draft.periodMs, periodOptions, periodMs => set({ periodMs }), 'health-setup-every'),
        choice(t(`${K}.alertAfter`, 'Alert after'), draft.consecutiveFailuresBeforeAlerting, thresholdOptions,
            consecutiveFailuresBeforeAlerting => set({ consecutiveFailuresBeforeAlerting }), 'health-setup-alert-after'),
    ];
    // A check opened to edit keeps its kind; a new one asks for it in one compact field before its address (lab
    // always-on-coherence-v6 Monitoring: Kind and Address on one line, stacked on a phone).
    const chosenKind = draft.contributedKind ? undefined : KINDS.find(kind => kind.id === draft.kind);
    const kindLabel = t(`${K}.kind`, 'Kind');
    const kindField = editingCheck ? null : h(Field, { key: 'kind', label: kindLabel },
        h(HappierChoiceField<SetupKind>, { label: kindLabel, theme, testID: 'health-setup-kind', value: chosenKind?.id,
            options: input.kinds.map(kind => ({ value: kind.id,
                label: kind.id === 'http' && input.httpTitle ? input.httpTitle : t(`${K}.kind.${kind.id}`, kind.title) })),
            onChange: next => {
                const kind = KINDS.find(candidate => candidate.id === next)?.id;
                if (kind) set({ kind, contributedKind: undefined, contributedValidator: undefined });
            },
            ...(chosenKind ? { leading: h(Icon, { name: chosenKind.icon, size: 'small', tone: 'secondary' }) } : {}) }));
    // What most checks never change waits one press away.
    const more = (...children: ReactElement[]) => h(CountedDisclosureItem, { key: 'more', testID: 'health-setup-more',
        title: t(`${K}.moreSettings`, 'More settings'), expanded: moreOpen, onExpandedChange: setMoreOpen,
        children: h(Stack, { gap: 'medium' }, ...children) });
    const nameField = text(t(`${K}.checkName`, 'Check name'), draft.name, value => set({ name: value }), {
        required: false, placeholder: t(`${K}.checkName.placeholder`, 'Optional custom name'), testID: 'health-setup-name',
    });
    const editNameField = editingCheck ? nameField : null;
    const moreNameFields = editingCheck ? [] : [nameField];
    return { minuteOptions, cadence, kindField, more, editNameField, moreNameFields };
}

/** The fields of a check a job pings: how often it does, and how late it may be. */
export function heartbeatFields(input: ReturnType<typeof checkFieldParts> & Readonly<{
    draft: Draft; set: (patch: Partial<Draft>) => void; t: Translate;
}>): (ReactElement | null)[] {
    const { draft, set, t, cadence, kindField, more, minuteOptions, editNameField, moreNameFields } = input;
    return [
        editNameField,
        h(Text, { key: 'about', tone: 'secondary', value: t(`${K}.heartbeat.about`,
            'After you add the check, Happier gives your job an address to ping. A missed ping counts as a failure.') }),
        pair('target', kindField, cadence[0]!, 'compactStart'),
        pair('grace', choice(t(`${K}.grace`, 'Grace'), draft.graceMs,
            [[0, t(`${K}.duration.none`, 'No grace')], ...minuteOptions],
            graceMs => set({ graceMs }), 'health-setup-grace'), cadence[1]!),
        ...(moreNameFields.length > 0 ? [more(...moreNameFields)] : []),
    ];
}

/** The fields of a check something connects to or resolves: an address with its status, a port, or a name's record. */
export function probeFields(input: ReturnType<typeof checkFieldParts> & Readonly<{
    draft: Draft; set: (patch: Partial<Draft>) => void; t: Translate; hostHint?: string;
    /** A line under the address, for every kind: why it can't be used, or who opens it. */
    refusal: ReactElement | null;
    endpointIssue?: string;
    /** The Home reads a page's status, never its words. */
    keyword?: false;
}>): (ReactElement | null)[] {
    const { draft, set, t, cadence, kindField, more, editNameField, moreNameFields, hostHint, refusal } = input;
    const issues = fieldIssues(draft, t);
    const endpointIssue = input.endpointIssue ?? issues.endpoint;
    return draft.kind === 'tcp' ? [
        editNameField,
        pair('target', kindField, text(t(`${K}.host`, 'Host'), draft.host, value => set({ host: value }), { monospace: true, url: true,
            placeholder: 'db.internal', ...(hostHint ? { description: hostHint } : {}), testID: 'health-setup-host' }), 'compactStart'),
        refusal,
        pair('port', text(t(`${K}.port`, 'Port'), draft.port, value => set({ port: value }), { numeric: true, placeholder: '5432',
            ...(issues.port ? { issue: issues.port } : {}), testID: 'health-setup-port' }), cadence[0]!),
        more(...moreNameFields, cadence[1]!),
    ] : draft.kind === 'dns' ? [
        editNameField,
        pair('target', kindField, text(t(`${K}.hostname`, 'Name'), draft.hostname, value => set({ hostname: value }), { monospace: true,
            url: true, placeholder: 'shop.example.com', testID: 'health-setup-hostname' }), 'compactStart'),
        refusal,
        pair('answer', h(Field, { label: t(`${K}.recordType`, 'Record') }, h(Select, { label: t(`${K}.recordType`, 'Record'),
            presentation: 'field', value: draft.recordType, testID: 'health-setup-record-type',
            options: RECORD_TYPES.map(type => ({ value: type, label: type })),
            onChange: next => { const found = RECORD_TYPES.find(type => type === next); if (found) set({ recordType: found }); } })),
        text(t(`${K}.expectedAnswer`, 'Expected answer'), draft.expectedAnswer, value => set({ expectedAnswer: value }), {
            monospace: true, required: false, placeholder: '203.0.113.10',
            description: t(`${K}.expectedAnswer.hint`, 'Leave empty to only check that the name resolves.'), testID: 'health-setup-expected-answer' })),
        pair('cadence', cadence[0]!, cadence[1]!),
        ...(moreNameFields.length > 0 ? [more(...moreNameFields)] : []),
    ] : [
        editNameField,
        pair('target', kindField, text(t(`${K}.endpoint`, 'Endpoint'), draft.endpoint, value => set({ endpoint: value }), { monospace: true,
            url: true, placeholder: draft.kind === 'certificate' ? 'https://shop.example.com' : 'https://status.example.com',
            ...(hostHint ? { description: hostHint } : {}), ...(endpointIssue ? { issue: endpointIssue } : {}), testID: 'health-setup-endpoint' }), 'compactStart'),
        refusal,
        pair('expect', text(t(`${K}.expectStatus`, 'Expect status'), draft.expectStatus, value => set({ expectStatus: value }), {
            numeric: true, ...(issues.expectStatus ? { issue: issues.expectStatus } : {}), testID: 'health-setup-expect-status' }), cadence[0]!),
        more(...moreNameFields, cadence[1]!, ...(draft.kind === 'http' && input.keyword !== false ? [text(t(`${K}.keyword`, 'Page contains'), draft.keyword, value => set({ keyword: value }), {
            required: false, placeholder: 'All systems operational', testID: 'health-setup-keyword' })] : [])),
    ];
}
