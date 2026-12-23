import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import {
    HomeEconomicsRateCardV1Schema,
    type HomeEconomicsRateCardV1,
    type HomeEconomicsRatesV1,
} from '@happier-dev/protocol/home/economics';

import { useNavigation } from '@/components/appShell/workspace/destinationRoute';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeGovernanceFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { applyHomeEconomicsRates, readHomeEconomicsRates } from '@/sync/ops/home/homeEconomicsOperations';
import { readServerAccountScopeOwnerLifetime, serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

const voiceFields = [
    { key: 'inputPerMillionTokens', label: 'rateInput', unit: 'rateUnitMillionTokens' },
    { key: 'cachedInputPerMillionTokens', label: 'rateCachedInput', unit: 'rateUnitMillionTokens' },
    { key: 'outputPerMillionTokens', label: 'rateOutput', unit: 'rateUnitMillionTokens' },
    { key: 'sttPerMinute', label: 'rateStt', unit: 'rateUnitMinute' },
    { key: 'ttsPerMillionCharacters', label: 'rateTts', unit: 'rateUnitMillionCharacters' },
] as const satisfies readonly { key: keyof HomeEconomicsRateCardV1['voice']; label: string; unit: string }[];

const storageField = { key: 'storageUsdPerGiBMonth', label: 'rateStorage', unit: 'rateUnitGiBMonth' } as const;
const fields = [...voiceFields, storageField] as const;
type RateField = (typeof fields)[number]['key'];
type Version = HomeEconomicsRatesV1['versions'][number];

type RatesRead = Awaited<ReturnType<typeof readHomeEconomicsRates>>;

/** Keep the Rates read with the mounted Economics page while its tabs change. */
export function useHomeEconomicsRates(context: HomeAdministrationContext, visible: boolean) {
    const { scope, credentialLifetime } = context;
    const owner = credentialLifetime ? readServerAccountScopeOwnerLifetime(credentialLifetime) : credentialLifetime;
    const key = serverAccountScopeKeySuffix(scope);
    const [read, setRead] = React.useState<Readonly<{
        key: string;
        owner: typeof owner;
        attempt: number;
        result: RatesRead;
    }> | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const current = read?.key === key && read.owner === owner && owner?.isCurrent() !== false ? read : null;
    const settledAttempt = current?.attempt;
    React.useEffect(() => {
        if (!visible || settledAttempt === attempt || owner?.isCurrent() === false) return;
        const controller = new AbortController();
        const retirement = owner?.onRetire(() => controller.abort());
        void readHomeEconomicsRates(scope, controller.signal).then(result => {
            if (!controller.signal.aborted) setRead({ key, owner, attempt, result });
        });
        return () => {
            retirement?.dispose();
            controller.abort();
        };
    }, [visible, scope, key, owner, attempt, settledAttempt]);
    return {
        current,
        reload: () => setAttempt(previous => previous + 1),
        adopt: (value: HomeEconomicsRatesV1) => setRead({ key, owner, attempt, result: { kind: 'succeeded', value } }),
    };
}

export function HomeEconomicsRates({ context, rates }: Readonly<{
    context: HomeAdministrationContext;
    rates: ReturnType<typeof useHomeEconomicsRates>;
}>) {
    const { current, reload, adopt } = rates;
    const read = current?.result;
    if (!read) return <ItemGroup><ItemLoadStateRows state={{ kind: 'loading' }} /></ItemGroup>;
    if (read.kind === 'failed') {
        const notice = homeGovernanceFailureNotice(read.failure, { effect: 'read' });
        return <ItemGroup><SurfaceStateCard kind={read.failure.kind === 'forbidden' ? 'denied' : 'error'}
            size="line" title={t('homeGovernance.economics.costRatesReadFailed')} reason={notice.body}
            action={{ label: t('homeGovernance.retry'), onPress: reload }} /></ItemGroup>;
    }
    return <RateEditor key={current.attempt} context={context} history={read.value}
        onSave={adopt} onReload={reload} />;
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

    const navigation = useNavigation();
    const discard = React.useCallback(() => {
        setDraft({});
        setState({});
    }, []);
    useUnsavedDraftNavigationGuard({ navigation, isDirty: changed, onDiscard: discard, tag: 'HomeEconomicsRates.beforeRemove' });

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

    const changedCount = fields.filter(({ key }) => isFieldChanged(key)).length;
    function isFieldChanged(field: RateField): boolean {
        return !selected && draft[field] !== undefined && draft[field] !== rateFieldValue(current, field);
    }
    const nextVersion = (current?.version ?? 0) + 1;
    const dateOf = (version: Version) => formatWithCachedDateTimeFormatter(Date.parse(version.effectiveAt), undefined, { dateStyle: 'medium' });
    const rateRow = ({ key, label, unit }: (typeof fields)[number]) => {
        const title = t(`homeGovernance.economics.${label}`);
        const changedField = isFieldChanged(key);
        const invalid = changedField && !Number.isFinite(parseRate(fieldValue(key)));
        return <Item key={key} title={title}
            titleAccessory={changedField ? <StatusPill variant="attention" chrome="plain"
                label={t('homeGovernance.economics.costRatesChangedMark')} /> : undefined}
            subtitle={changedField && current
                ? t('homeGovernance.economics.costRatesWas', { value: rateFieldValue(current, key) }) : undefined}
            rightElement={
                <FieldTextInput value={fieldValue(key)} accessibilityLabel={title}
                    editable={enabled} inputMode="decimal" textAlign="right" selectTextOnFocus
                    testID={`home-economics-rate:${key}`} staged={changedField && !invalid}
                    error={invalid ? t('homeGovernance.economics.costRatesInvalid') : null}
                    trailing={<Text variant="body" style={styles.unit}>{t(`homeGovernance.economics.${unit}`)}</Text>}
                    onChangeText={value => setDraft(previous => ({ ...previous, [key]: value }))} />
            } />;
    };

    return (
        <>
            {changedCount > 0 || state.failure ? (
                <ItemGroup>
                    <SurfaceStateCard kind={state.failure ? 'error' : 'warning'} size="line"
                        testID="home-economics-rates-draft"
                        title={state.failure ?? t('homeGovernance.economics.costRatesDraftTitle', { count: changedCount, version: nextVersion })}
                        reason={state.failure ? undefined : t('homeGovernance.economics.costRatesDraftBody')}
                        action={state.conflict
                            ? { label: t('homeGovernance.retry'), onPress: onReload, testID: 'home-economics-rates-reload' }
                            : { label: t('homeGovernance.economics.costRatesSaveVersion', { version: nextVersion }),
                                testID: 'home-economics-rates-save', busy: state.busy === true,
                                disabled: !enabled || !changed || !parsed.success, invitation: true, onPress: () => save() }}
                        secondaryAction={changedCount > 0 && !state.busy ? {
                            label: t('homeGovernance.economics.costRatesDiscard'), testID: 'home-economics-rates-discard',
                            onPress: discard,
                        } : undefined} />
                </ItemGroup>
            ) : null}
            <ItemGroup title={t('homeGovernance.economics.costRatesVersionTitle')}
                description={t('homeGovernance.economics.costRatesVersionBody')}>
                {selected ? (
                    <Item title={t('homeGovernance.economics.costRatesShowing', { version: selected.version })}
                        subtitle={dateOf(selected)} testID="home-economics-rates-showing"
                        rightElement={<RoundButton size="small" display="secondary"
                            title={t('homeGovernance.economics.costRatesBackToCurrent')}
                            onPress={() => setSelectedVersion(null)} />} />
                ) : (
                    <Item title={t('homeGovernance.economics.costRatesCurrent')}
                        subtitle={current
                            ? t('homeGovernance.economics.costRatesEffective', { version: current.version, date: dateOf(current) })
                            : t('homeGovernance.economics.costRatesNeverSet')} />
                )}
            </ItemGroup>
            <ItemGroup title={t('homeGovernance.economics.costVoice')}
                description={t('homeGovernance.economics.costRatesVoiceBody')}>
                {voiceFields.map(rateRow)}
            </ItemGroup>
            <ItemGroup title={t('homeGovernance.economics.costStorage')}
                description={t('homeGovernance.economics.costRatesStorageBody')}>
                {rateRow(storageField)}
            </ItemGroup>
            {history.versions.length > 0 ? (
                <ItemGroup title={t('homeGovernance.economics.costRatesHistory')}>
                    {[...history.versions].reverse().map(version => {
                        const isLatest = version.version === current?.version;
                        return <Item key={version.version} testID={`home-economics-rate-version:${version.version}`}
                            title={t('homeGovernance.economics.costRatesVersionN', { version: version.version })}
                            subtitle={isLatest ? t('homeGovernance.economics.costRatesInUse', { date: dateOf(version) }) : dateOf(version)}
                            selected={isLatest ? !selected : selectedVersion === version.version}
                            onPress={() => setSelectedVersion(isLatest ? null : version.version)} />;
                    })}
                </ItemGroup>
            ) : null}
        </>
    );
}

const styles = StyleSheet.create(theme => ({
    unit: { color: theme.colors.text.secondary },
}));
