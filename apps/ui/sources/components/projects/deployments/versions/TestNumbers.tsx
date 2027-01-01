import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { TestGoals, type TestGroup } from './TestGoals';
import { TestLimits } from './TestLimits';
import { TEST_PART_CARDS, TestParts, type TestPart, type TestPartKind } from './TestParts';
import { measureOf, versionBeside, type DeploymentTestReading } from './testReading';
import { TestWay, TestWayRefused, type TestWayRefusal, type TestWayStep } from './TestWay';
import { VersionNotes } from './VersionNotes';

type CardId = typeof TEST_PART_CARDS[number]['id'];

/** What stands behind the numbers of a test, read when it is looked at. */
export type TestNumberParts = Readonly<{
    group: TestGroup;
    onGroup: (group: TestGroup) => void;
    grouped: DeploymentTestReading | null;
    kinds: Readonly<Record<CardId, TestPartKind>>;
    onKind: (card: CardId, kind: TestPartKind) => void;
    parts: Readonly<Record<CardId, TestPart>>;
    /** Null without steps that lead to this goal. */
    way: readonly TestWayStep[] | null;
    wayRefused?: TestWayRefusal;
    /** Product with this test, and one row or one version of it. */
    onOpenProduct: (row?: Readonly<{ kind: TestPartKind; key: string | null }>, versionId?: string) => void;
}>;

const TWO_CARDS_PX = 720;

/** Everything the test counted: one number at a time by the day, then who they were, how they got there, and what must not get worse. */
export const TestNumbers = React.memo(function TestNumbers({ reading, choices, over, winnerId, replaced, days, day, spokenDay, behind, notKept = false, begun = false, onAskAboutEvent }: Readonly<{
    reading: DeploymentTestReading;
    choices: readonly DeploymentVersionChoiceView[];
    over: boolean;
    winnerId: string | null;
    replaced: boolean;
    /** How many days new visitors come in. */
    days: number;
    day: (atMs: number) => string;
    spokenDay: (atMs: number) => string;
    behind?: TestNumberParts;
    /** This round was saved without what stands behind its numbers. */
    notKept?: boolean;
    /** Its first day isn’t over. */
    begun?: boolean;
    /** Lets an agent look at how this measure's event is sent. */
    onAskAboutEvent?: (measureId: string) => void;
}>) {
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const main = reading.comparison.goals.find((goal) => goal.purpose === 'main');
    if (!main) return null;
    const measure = { kind: measureOf(reading, main.id).kind, unit: main.unit };
    const wide = width >= TWO_CARDS_PX;
    const way = behind?.way && behind.way.length > 1 ? <TestWay steps={behind.way} choices={choices} replaced={replaced} onOpenProduct={() => behind.onOpenProduct()} />
        : behind?.wayRefused ? <TestWayRefused {...behind.wayRefused} /> : null;
    const limits = reading.comparison.limits.length > 0 ? <TestLimits reading={reading} choices={choices} over={over} besideId={winnerId ?? versionBeside(reading.comparison, choices)} replaced={replaced} onAskAboutEvent={onAskAboutEvent} /> : null;
    const parts = behind ? TEST_PART_CARDS.map((card) => (
        <TestParts key={card.id} card={card} kind={behind.kinds[card.id]} onKind={(kind) => behind.onKind(card.id, kind)} part={behind.parts[card.id]} measure={measure} choices={choices} replaced={replaced} onOpenProduct={behind.onOpenProduct} />
    )) : [];
    const row = (cards: readonly React.ReactElement[], weights: readonly number[] = []) => cards.length === 0 ? null : (
        <View style={wide ? styles.row : styles.stack}>
            {cards.map((card, index) => <View key={card.key ?? index} style={wide ? [styles.half, { flexGrow: weights[index] ?? 1 }] : null}>{card}</View>)}
        </View>
    );
    const whys = [way, limits].filter((card): card is React.ReactElement => card !== null);
    const early = !over && (begun || reading.comparison.cohorts.length < 1);
    return (
        <View testID="visitor-test.numbers" onLayout={onLayout}>
            <Text variant="heading" emphasis="semiBold" style={styles.title} accessibilityRole="header">{t('visitorVersions.allNumbers')}</Text>
            <View style={styles.stack}>
                <TestGoals reading={reading} grouped={behind?.grouped ?? null} group={behind?.group ?? 'all'} {...(behind ? { onGroup: behind.onGroup } : {})} choices={choices} over={over} winnerId={winnerId}
                    days={days} day={day} spokenDay={spokenDay} replaced={replaced} onAskAboutEvent={onAskAboutEvent} />
                {notKept && !behind ? <VersionNotes notes={[{ id: 'behind', icon: 'info', text: t('visitorVersions.behindNotKept') }]} /> : null}
                {early ? null : over ? <>{row(whys, way ? [1.4, 1] : [])}{row(parts)}</> : <>{row(parts.slice(0, 2))}{row([...parts.slice(2), ...whys].slice(0, 2))}{row([...parts.slice(2), ...whys].slice(2))}</>}
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    title: { color: theme.colors.text.primary, fontSize: 20, lineHeight: 26, letterSpacing: -0.4, marginBottom: theme.space.s12 },
    stack: { gap: theme.space.s16 },
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s16 },
    half: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
}));
