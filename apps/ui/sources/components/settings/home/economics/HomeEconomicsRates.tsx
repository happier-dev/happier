import * as React from 'react';
import {
    HomeEconomicsRateCardV1Schema,
    type HomeEconomicsRateCardV1,
    type HomeEconomicsRatesV1,
} from '@happier-dev/protocol/home/economics';

import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeGovernanceFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { applyHomeEconomicsRates, readHomeEconomicsRates } from '@/sync/ops/home/homeEconomicsOperations';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

const voiceFields = [
    { key: 'inputPerMillionTokens', label: 'rateInput' },
    { key: 'cachedInputPerMillionTokens', label: 'rateCachedInput' },
    { key: 'outputPerMillionTokens', label: 'rateOutput' },
    { key: 'sttPerMinute', label: 'rateStt' },
    { key: 'ttsPerMillionCharacters', label: 'rateTts' },
] as const satisfies readonly { key: keyof HomeEconomicsRateCardV1['voice']; label: string }[];

const fields = [...voiceFields, { key: 'storageUsdPerGiBMonth', label: 'rateStorage' }] as const;
type RateField = (typeof fields)[number]['key'];
type Version = HomeEconomicsRatesV1['versions'][number];

export function HomeEconomicsRates({ context }: Readonly<{ context: HomeAdministrationContext }>) {
    const [read, setRead] = React.useState<Awaited<ReturnType<typeof readHomeEconomicsRates>> | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const { scope } = context;
    React.useEffect(() => {
        const controller = new AbortController();
        void readHomeEconomicsRates(scope, controller.signal).then(result => {
            if (!controller.signal.aborted) setRead(result);
        });
        return () => controller.abort();
    }, [scope, attempt]);
    function reload() {
        setRead(null);
        setAttempt(previous => previous + 1);
    }

    if (!read) return <ItemGroup><ItemLoadStateRows state={{ kind: 'loading' }} /></ItemGroup>;
    if (read.kind === 'failed') {
        const notice = homeGovernanceFailureNotice(read.failure, { effect: 'read' });
        return <ItemGroup><SurfaceStateCard kind={read.failure.kind === 'forbidden' ? 'denied' : 'error'}
            size="line" title={t('homeGovernance.economics.costRatesReadFailed')} reason={notice.body}
            action={{ label: t('homeGovernance.retry'), onPress: reload }} /></ItemGroup>;
    }
    return <RateEditor context={context} history={read.value}
        onSave={value => setRead({ kind: 'succeeded', value })} onReload={reload} />;
}

function rateFieldValue(version: Version | undefined, field: RateField): string {
    if (!version) return '';
    return String(field === 'storageUsdPerGiBMonth' ? version.rates.storageUsdPerGiBMonth : version.rates.voice[field]);
}

function parseRate(value: string): number {
    const text = value.trim().replace(',', '.');
    return /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ? Number(text) : Number.NaN;
}

function RateEditor({ context, history, onReload, onSave }: Readonly<{
    context: HomeAdministrationContext;
    history: HomeEconomicsRatesV1;
    onReload: () => void;
    onSave: (history: HomeEconomicsRatesV1) => void;
}>) {
    const current = history.versions.at(-1);
    const [draft, setDraft] = React.useState<Partial<Record<RateField, string>>>({});
    const [selectedVersion, setSelectedVersion] = React.useState<number | null>(null);
    const [state, setState] = React.useState<{ busy?: true; failure?: string; conflict?: boolean }>({});
    const inFlight = React.useRef(false);
    const selected = history.versions.find(version => version.version === selectedVersion);
    const fieldValue = (field: RateField) => selected
        ? rateFieldValue(selected, field)
        : draft[field] ?? rateFieldValue(current, field);
    const parsed = HomeEconomicsRateCardV1Schema.safeParse({
        v: 1,
        voice: Object.fromEntries(voiceFields.map(({ key }) => [key, parseRate(fieldValue(key))])),
        storageUsdPerGiBMonth: parseRate(fieldValue('storageUsdPerGiBMonth')),
    });
    const enabled = !selected && context.mutationsAvailable && !context.approvalPending && !state.busy && !state.conflict;
    const changed = fields.some(({ key }) => draft[key] !== undefined && draft[key] !== rateFieldValue(current, key));

    async function save() {
        if (!enabled || !changed || !parsed.success || inFlight.current) return;
        const lifetime = context.credentialLifetime;
        inFlight.current = true;
        setState({ busy: true });
        try {
            const outcome = await applyHomeEconomicsRates(context.scope, {
                expectedVersion: current?.version ?? null, rates: parsed.data,
            });
            if (lifetime?.isCurrent() === false) return;
            if (outcome.kind === 'succeeded') {
                setDraft({});
                setState({});
                onSave(outcome.value);
            } else if (outcome.kind === 'failed') {
                const conflict = outcome.failure.code === 'operator_cost_rate_version_conflict';
                setState({ conflict, failure: conflict ? t('homeGovernance.economics.costRatesConflict')
                    : homeGovernanceFailureNotice(outcome.failure).body });
            } else {
                context.refresh();
                setState({});
            }
        } catch {
            if (lifetime?.isCurrent() !== false) setState({ failure: t('homeGovernance.economics.costRatesSaveFailed') });
        } finally {
            inFlight.current = false;
        }
    }

    return (
        <>
            <ItemGroup title={t('homeGovernance.economics.ratesTab')}>
                {fields.map(({ key, label }) => {
                    const title = t(`homeGovernance.economics.${label}`);
                    return <Item key={key} title={title} rightElement={
                        <FieldTextInput value={fieldValue(key)} accessibilityLabel={title}
                            editable={enabled} inputMode="decimal" testID={`home-economics-rate:${key}`}
                            error={!selected && draft[key] !== undefined && !Number.isFinite(parseRate(fieldValue(key)))
                                ? t('homeGovernance.economics.costRatesInvalid') : null}
                            onChangeText={value => setDraft(previous => ({ ...previous, [key]: value }))} />
                    } />;
                })}
            </ItemGroup>
            {!selected ? <SectionButtonRow footnote={state.failure} footnoteTone="danger">
                <RoundButton size="small" title={t('homeGovernance.economics.costRatesSave')}
                    testID="home-economics-rates-save" disabled={!enabled || !changed || !parsed.success}
                    loading={state.busy} onPress={() => void save()} />
                {state.conflict ? <RoundButton size="small" title={t('homeGovernance.retry')} onPress={onReload} /> : null}
            </SectionButtonRow> : null}
            <ItemGroup title={t('homeGovernance.economics.costRatesHistory')}>
                {history.versions.length === 0 ? <Item title={t('homeGovernance.economics.costRatesNeverSet')} /> : null}
                {[...history.versions].reverse().map(version => {
                    const isLatest = version.version === current?.version;
                    return <Item key={version.version} testID={`home-economics-rate-version:${version.version}`}
                        title={t('homeGovernance.economics.costRatesEffective', {
                            version: version.version, date: formatWithCachedDateTimeFormatter(Date.parse(version.effectiveAt), undefined, {
                                dateStyle: 'medium', timeStyle: 'short',
                            }),
                        })}
                        selected={isLatest ? !selected : selectedVersion === version.version}
                        onPress={() => setSelectedVersion(isLatest ? null : version.version)} />;
                })}
            </ItemGroup>
        </>
    );
}
