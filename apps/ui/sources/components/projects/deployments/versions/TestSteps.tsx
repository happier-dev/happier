import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import type { DeploymentTestLink } from './useDeploymentTestLinks';

const DOT_PX = 16;

export type TestStepId = 'designs' | 'built' | 'hidden' | 'ready' | 'running' | 'decided';
const NAMES = { designs: 'visitorVersions.stepDesigns', built: 'visitorVersions.stepBuilt', hidden: 'visitorVersions.stepHidden', ready: 'visitorVersions.stepMade',
    running: 'visitorVersions.stepRunning', decided: 'visitorVersions.stepDecided' } as const satisfies Record<TestStepId, string>;

/** The steps a test goes through: what an agent builds is drawn, built and put online first; a small change only waits for its start. */
export function testSteps(links: readonly DeploymentTestLink[]): readonly TestStepId[] {
    const has = (kind: DeploymentTestLink['kind']) => links.some((link) => link.kind === kind);
    if (!has('design') && !has('session') && !has('pullRequest')) return ['ready', 'running', 'decided'];
    return [...(has('design') ? ['designs' as const] : []), 'built', 'hidden', 'running', 'decided'];
}

/** Where a test stands. `at` is the step it is in; the last one is done once somebody has `chosen`. */
export const TestSteps = React.memo(function TestSteps({ steps, at: step, chosen = false }: Readonly<{ steps: readonly TestStepId[]; at: TestStepId; chosen?: boolean }>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const names = steps.map((id) => t(NAMES[id]));
    const at = Math.max(0, steps.indexOf(step));
    return (
        <View testID="visitor-test.steps" accessible accessibilityRole="progressbar" accessibilityLabel={names[at]}
            accessibilityValue={{ min: 1, max: names.length, now: at + 1, text: names[at] }} style={[styles.root, phone ? styles.rootPhone : null]}>
            {names.map((name, index) => {
                const done = index < at || chosen;
                const now = index === at && !done;
                const last = index === names.length - 1;
                return (
                    <View key={name} style={last ? styles.last : styles.step}>
                        <View style={styles.rail}>
                            <View style={[styles.dot, done || now ? styles.dotReached : null]}>
                                {done ? <Icon name="check" size={9} color={theme.colors.surface.base} /> : now ? <View style={styles.dotCore} /> : null}
                            </View>
                            {last ? null : <View style={[styles.line, index < at ? styles.lineReached : null]} />}
                        </View>
                        {!phone ? <Text variant="body" emphasis={now ? 'semiBold' : undefined} style={done || now ? styles.name : styles.nameAhead} numberOfLines={1}>{name}</Text>
                            // A phone has room for one name: the step it is in.
                            : index !== at ? null : <View style={[styles.under, index === 0 ? styles.underFirst : last ? styles.underLast : null]}>
                                <Text variant="body" emphasis={now ? 'semiBold' : undefined} style={styles.name} numberOfLines={1}>{name}</Text>
                            </View>}
                    </View>
                );
            })}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { flexDirection: 'row' },
    step: { flex: 1, gap: theme.space.s8 },
    last: { gap: theme.space.s8 },
    rail: { flexDirection: 'row', alignItems: 'center', height: DOT_PX },
    dot: { width: DOT_PX, height: DOT_PX, borderRadius: DOT_PX / 2, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: theme.colors.border.default },
    dotReached: { borderWidth: 0, backgroundColor: theme.colors.text.primary },
    dotCore: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.surface.base },
    line: { flex: 1, height: 2, backgroundColor: theme.colors.border.divider },
    lineReached: { backgroundColor: theme.colors.text.primary },
    rootPhone: { minHeight: DOT_PX + 28 },
    under: { position: 'absolute', top: DOT_PX + 8, left: DOT_PX / 2 - 80, width: 160, alignItems: 'center' },
    underFirst: { left: 0, alignItems: 'flex-start' },
    underLast: { left: undefined, right: 0, alignItems: 'flex-end' },
    name: { color: theme.colors.text.primary },
    nameAhead: { color: theme.colors.text.secondary },
}));
