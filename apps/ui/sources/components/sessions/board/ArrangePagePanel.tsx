import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { HostedHtmlPagePart } from '@/components/plugins/hostedWeb/hostedHtmlVisualSnapshotCapture';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { WidgetFlowPanel, WidgetFlowTextAction } from '@/components/widgets/flow/WidgetFlowPanel';
import { t } from '@/text';

import type { usePageParts } from './kept/usePageParts';

type Control = Readonly<{ focus: () => void }>;

/**
 * Arrange a live page for yourself: its parts one under the other, moved, taken out and put back. The page behind
 * follows each step at once; nothing is kept until Done, and closing any other way leaves it as it was.
 */
export function ArrangePagePanel(props: Readonly<{
    page: Pick<ReturnType<typeof usePageParts>, 'parts' | 'arrangement' | 'preview' | 'arrange' | 'pending'>;
    onClose: () => void;
    testID: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const { onClose, page, testID } = props;
    const { arrange, arrangement, pending, preview } = page;
    // A new version of the page loads for a moment without parts: the list stays until it names them again.
    const lastParts = React.useRef<readonly HostedHtmlPagePart[]>([]);
    if (page.parts) lastParts.current = page.parts;
    const parts = placeParts(lastParts.current, arrangement?.order ?? [], arrangement?.takenOut);
    const shown = parts.filter(part => !part.takenOut);
    const takenOut = parts.filter(part => part.takenOut);
    const [refused, setRefused] = React.useState(false);
    React.useEffect(() => () => preview(undefined), [preview]);
    const open = React.useRef(true);
    React.useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);

    const controls = React.useRef(new Map<string, Control>());
    const nextFocus = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (nextFocus.current === null) return;
        controls.current.get(nextFocus.current)?.focus();
        nextFocus.current = null;
    });
    const control = (id: string) => (node: Control | null) => {
        if (node) controls.current.set(id, node);
        else controls.current.delete(id);
    };

    const show = (order: readonly HostedHtmlPagePart[], out: ReadonlySet<string>) => {
        const known = new Set(parts.map(part => part.id));
        // A part the page leaves out just now stays taken out for when it comes back.
        const absent = (arrangement?.takenOut ?? []).filter(id => !known.has(id));
        setRefused(false);
        preview({ order: order.map(part => part.id), takenOut: [...absent, ...out] });
    };
    const outIds = () => new Set(takenOut.map(part => part.id));
    const move = (index: number, direction: 'up' | 'down') => {
        const next = index + (direction === 'up' ? -1 : 1);
        const part = shown[index]!;
        const reordered = shown.filter(candidate => candidate !== part);
        reordered.splice(next, 0, part);
        nextFocus.current = `${part.id}.${next === 0 ? 'down' : next === shown.length - 1 ? 'up' : direction}`;
        // Taken-out parts keep their own places among the shown ones.
        const queue = [...reordered];
        show(parts.map(candidate => (candidate.takenOut ? candidate : queue.shift()!)), outIds());
        announceAccessibilityMessage(t('workflows.run.stepIo.position', { position: next + 1, total: shown.length }));
    };
    const takeOut = (part: HostedHtmlPagePart) => {
        nextFocus.current = `${part.id}.back`;
        show(parts, outIds().add(part.id));
    };
    const putBack = (part: HostedHtmlPagePart) => {
        const out = outIds();
        out.delete(part.id);
        nextFocus.current = `${part.id}.out`;
        show(parts, out);
    };
    const done = async () => {
        const result = await arrange(arrangement);
        if (result.ok) onClose();
        else if (open.current) setRefused(true);
        // Closed while it was still saving: the refusal is said where the person is now.
        else publishPresentationNotice({ key: testID, severity: 'error', message: t('keptPages.failed') });
    };

    return (
        <WidgetFlowPanel
            title={t('keptPages.arrangeTitle')}
            hint={t('keptPages.arrangeHint')}
            testID={testID}
            error={refused ? t('keptPages.failed') : null}
            onCancel={onClose}
            primary={{ label: t('common.done'), testID: `${testID}.done`, onPress: () => { void done(); }, busy: pending }}
        >
            <View accessibilityRole="list">
                {shown.map((part, index) => (
                    <View key={part.id} testID={`${testID}.part:${part.id}`} style={[styles.row, index > 0 ? styles.divided : null]}>
                        <Text variant="label" style={styles.label} numberOfLines={2}>{part.label}</Text>
                        <View style={styles.controls}>
                            {(['up', 'down'] as const).map(direction => {
                                const label = t(direction === 'up' ? 'workflows.editor.moveUp' : 'workflows.editor.moveDown');
                                return <IconButton key={direction} testID={`${testID}.${direction}:${part.id}`} variant="plain"
                                    iconName={direction === 'up' ? 'arrow-up' : 'arrow-down'}
                                    accessibilityLabel={`${label} · ${part.label}`} tooltip={label}
                                    disabled={pending || (direction === 'up' ? index === 0 : index === shown.length - 1)}
                                    controlRef={control(`${part.id}.${direction}`)}
                                    onPress={() => move(index, direction)} />;
                            })}
                            <IconButton testID={`${testID}.out:${part.id}`} variant="plain" iconName="x"
                                accessibilityLabel={`${t('keptPages.remove')} · ${part.label}`} tooltip={t('keptPages.remove')}
                                disabled={pending} controlRef={control(`${part.id}.out`)} onPress={() => takeOut(part)} />
                        </View>
                    </View>
                ))}
            </View>
            {takenOut.length > 0 ? (
                <View style={styles.out}>
                    <Text variant="meta" style={styles.quiet}>{t('keptPages.arrangeOut')}</Text>
                    {takenOut.map(part => (
                        <RoundButton key={part.id} testID={`${testID}.back:${part.id}`} size="small" display="inverted" title={part.label}
                            accessibilityLabel={`${t('keptPages.arrangeBack')} · ${part.label}`}
                            leading={<Icon name="plus" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
                            disabled={pending} controlRef={control(`${part.id}.back`)} onPress={() => putBack(part)} />
                    ))}
                </View>
            ) : null}
            {arrangement ? (
                <View style={styles.reset}>
                    <WidgetFlowTextAction testID={`${testID}.reset`} label={t('keptPages.arrangeReset')} disabled={pending}
                        onPress={() => { setRefused(false); preview(null); }} />
                </View>
            ) : null}
        </WidgetFlowPanel>
    );
}

/**
 * The parts as the arrangement on screen puts them. The page answers a moment later in the same order; until then a
 * second press must build on the first. A part the arrangement doesn't name stays behind the one the page has it after.
 */
function placeParts(parts: readonly HostedHtmlPagePart[], order: readonly string[], takenOut: readonly string[] | undefined): readonly HostedHtmlPagePart[] {
    if (!takenOut) return parts;
    let place = -1;
    return parts
        .map(part => ({ part, place: place = order.includes(part.id) ? order.indexOf(part.id) : place }))
        .sort((a, b) => a.place - b.place)
        .map(({ part }) => ({ ...part, takenOut: takenOut.includes(part.id) }));
}

const styles = StyleSheet.create(theme => ({
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, minHeight: 44 },
    divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    label: { flex: 1, minWidth: 0, color: theme.colors.text.primary },
    controls: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    out: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8, paddingTop: theme.space.s12 },
    quiet: { color: theme.colors.text.secondary },
    reset: { paddingTop: theme.space.s12, alignItems: 'flex-start' },
}));
