import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { useDeviceType } from '@/utils/platform/responsive';

import { readDeploymentReadRefusalRecovery } from '../deploymentPresentation';
import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { TestCard } from './TestCard';
import { measureFigure } from './testReading';
import { VersionBadge } from './VersionBadge';

export type TestWayStep = Readonly<{ id: string; title: string; versions: readonly Readonly<{ version: string; visitors: number }>[] }>;

/** Why the steps couldn’t be read: the code as answered, null while Insights itself is away. */
export type TestWayRefusal = Readonly<{ code: string | null; retry?: () => void }>;

const HIGHEST_BAR_PX = 44;

/** From the page to the goal: how many of each version's visitors came how far. */
export const TestWay = React.memo(function TestWay({ steps, choices, replaced, onOpenProduct }: Readonly<{
    /** Everybody who saw the page first, the goal last. */
    steps: readonly TestWayStep[];
    choices: readonly DeploymentVersionChoiceView[];
    replaced: boolean;
    onOpenProduct?: () => void;
}>) {
    const phone = useDeviceType() === 'phone';
    const first = steps[0];
    if (!first || steps.length < 2) return null;
    const visitors = (step: TestWayStep, id: string) => step.versions.find((version) => version.version === id)?.visitors ?? 0;
    return (
        <TestCard testID="visitor-test.way" title={t('visitorVersions.onTheWay')}
            end={onOpenProduct ? <TextLinkButton label={t('visitorVersions.openInProduct')} trailingIcon="arrow-right" size="body" onPress={onOpenProduct} /> : undefined}>
            <View style={styles.rows}>
                <View style={styles.row}>
                    <View style={phone ? styles.labelPhone : styles.label} />
                    {choices.map((choice, index) => <View key={choice.id} style={styles.badge}><VersionBadge original={choice.original} index={index} replaced={replaced} /></View>)}
                </View>
                {steps.map((step) => (
                    <View key={step.id} style={[styles.row, styles.step]}>
                        <Text variant="body" emphasis="medium" style={[styles.strong, phone ? styles.labelPhone : styles.label, styles.words]}>{step.title}</Text>
                        {choices.map((choice) => {
                            const all = visitors(first, choice.id), here = visitors(step, choice.id), part = all === 0 ? 0 : here / all;
                            return (
                                <View key={choice.id} style={styles.column}>
                                    <View style={[styles.bar, { height: Math.max(3, Math.sqrt(part) * HIGHEST_BAR_PX) }]} />
                                    <Text variant="meta" style={styles.figure} numberOfLines={1}>{step === first ? formatWithCachedNumberFormatter(here) : all === 0 ? '–' : measureFigure('rate', 'rate', part)}</Text>
                                </View>
                            );
                        })}
                    </View>
                ))}
            </View>
            <Text variant="body" style={styles.note}>{t('visitorVersions.wayNote')}</Text>
        </TestCard>
    );
});

/** The same card without its steps. The numbers above it were read apart and stay. */
export const TestWayRefused = React.memo(function TestWayRefused({ code, retry }: TestWayRefusal) {
    return (
        <TestCard testID="visitor-test.way" title={t('visitorVersions.onTheWay')}>
            <SurfaceStateCard kind="unavailable" size="line" title={t('visitorVersions.partsUnavailable')} reason={code === null ? undefined : readDeploymentReadRefusalRecovery(code)?.remedy}
                diagnosticCode={code} action={retry ? { label: t('common.retry'), onPress: retry, testID: 'visitor-test.way.retry' } : undefined} />
        </TestCard>
    );
});

const styles = StyleSheet.create((theme) => ({
    rows: { gap: theme.space.s8 },
    row: { flexDirection: 'row', alignItems: 'flex-end', columnGap: theme.space.s12 },
    step: { minHeight: 66 },
    label: { flexGrow: 1.1, flexShrink: 1, flexBasis: 0, minWidth: 110 },
    labelPhone: { width: 84 },
    words: { alignSelf: 'center' },
    badge: { flex: 1, alignItems: 'center' },
    column: { flex: 1, minWidth: 0 },
    bar: { borderTopLeftRadius: 5, borderTopRightRadius: 5, borderBottomLeftRadius: 2, borderBottomRightRadius: 2, backgroundColor: theme.colors.border.strong },
    figure: { textAlign: 'center', paddingTop: 3, color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    strong: { color: theme.colors.text.primary },
    note: { marginTop: theme.space.s10, marginBottom: theme.space.s6, color: theme.colors.text.secondary },
}));
