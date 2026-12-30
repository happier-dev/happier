import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Text } from '@/components/ui/text/Text';

let nextItemKey = 0;
function createItemKey(): string {
    nextItemKey += 1;
    return `item-${nextItemKey}`;
}

/**
 * An ordered list of short strings (command arguments, tokens) edited as one field per value, with
 * remove beside each and "add" below. Place it as a stacked row control (`accessoryLayout="stacked"`).
 * Return in the last field adds the next one, so a list can be typed without the pointer.
 */
export const StringListField = React.memo(function StringListField(props: Readonly<{
    values: readonly string[];
    onChange: (values: string[]) => void;
    /** Names each field for assistive technology, by position (1-based). */
    itemLabel: (position: number) => string;
    removeLabel: (position: number) => string;
    addLabel: string;
    /** Ordered fields can opt into moving a value with keyboard and touch controls. */
    reorder?: Readonly<{
        upLabel: string;
        downLabel: string;
        positionLabel: (position: number, total: number) => string;
    }>;
    itemPlaceholder?: string;
    monospace?: boolean;
    /** A value was committed: a field lost focus or an entry was removed (lists that save in place). */
    onCommit?: () => void;
    /** Why one entry is refused, said under its own field (`<testID>.item.<i>.error`). */
    itemError?: (index: number) => string | null;
    disabled?: boolean;
    /**
     * A flow sheet's framed rows: a value reads as a row under `icon`, a press on it types it again, and an empty or
     * refused one stays a field. `note` says once, under the last value, what the list means; "add" stands at its end.
     */
    rows?: Readonly<{ icon: IconName; note: string }>;
    /** Test id prefix: `<testID>.item.<i>` (its row at rest: `<testID>.item.<i>.row`), `<testID>.remove.<i>`, `<testID>.add`. */
    testID: string;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { values, onChange, reorder } = props;
    // Stable keys per value so removing one keeps the others' focus and cursor.
    const keysRef = React.useRef<string[]>([]);
    if (keysRef.current.length !== values.length) {
        keysRef.current = values.map((_, index) => keysRef.current[index] ?? createItemKey());
    }
    const [focusKey, setFocusKey] = React.useState<string | null>(null);
    // `rows` only: the value being typed keeps its field until the focus leaves it.
    const [typedKey, setTypedKey] = React.useState<string | null>(null);
    type Direction = 'up' | 'down';
    const moveControls = React.useRef(new Map<string, { focus: () => void }>());
    const movedControl = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (movedControl.current === null) return;
        moveControls.current.get(movedControl.current)?.focus();
        movedControl.current = null;
    }, [values]);

    const add = React.useCallback(() => {
        const key = createItemKey();
        keysRef.current = [...keysRef.current, key];
        setFocusKey(key);
        onChange([...values, '']);
    }, [onChange, values]);
    const remove = (index: number) => {
        keysRef.current = keysRef.current.filter((_, position) => position !== index);
        onChange(values.filter((_, position) => position !== index));
        props.onCommit?.();
    };
    const update = (index: number, text: string) => {
        onChange(values.map((value, position) => (position === index ? text : value)));
    };

    const move = (index: number, next: number, direction: Direction) => {
        if (!reorder || props.disabled || next < 0 || next >= values.length) return;
        const valuesInOrder = [...values];
        const keysInOrder = [...keysRef.current];
        const [value] = valuesInOrder.splice(index, 1);
        const [key] = keysInOrder.splice(index, 1);
        valuesInOrder.splice(next, 0, value!);
        keysInOrder.splice(next, 0, key!);
        keysRef.current = keysInOrder;
        const focusDirection = next === 0 ? 'down' : next === values.length - 1 ? 'up' : direction;
        movedControl.current = `${key}.${focusDirection}`;
        onChange(valuesInOrder);
        props.onCommit?.();
        announceAccessibilityMessage(reorder.positionLabel(next + 1, values.length));
    };

    if (props.rows) {
        const { icon, note } = props.rows;
        const glyph = <Icon name={icon} size={ICON_SIZE.md} color={theme.colors.text.secondary} />;
        const addLink = <View><TextLinkButton testID={`${props.testID}.add`} size="meta" tone="strong" label={props.addLabel} disabled={props.disabled} onPress={add} /></View>;
        return (
            <ItemGroup header="none" surface="choices" constrainToContentWidth={false}>
                {values.length === 0 ? <Item title={note} titleLines={0} icon={glyph} mode="info" showChevron={false} rightElement={addLink} /> : null}
                {values.map((value, index) => {
                    const key = keysRef.current[index]!;
                    const last = index === values.length - 1;
                    const end = (
                        <View style={styles.item}>
                            {values.length > 1 ? <IconButton testID={`${props.testID}.remove.${index}`} iconName="x" variant="plain" accessibilityLabel={props.removeLabel(index + 1)}
                                tooltip={props.removeLabel(index + 1)} disabled={props.disabled} onPress={() => remove(index)} /> : null}
                            {last ? addLink : null}
                        </View>
                    );
                    if (value.trim() !== '' && typedKey !== key && !props.itemError?.(index)) {
                        return <Item key={key} testID={`${props.testID}.item.${index}.row`} title={value} titleLines={2} {...(last ? { subtitle: note, subtitleLines: 0 } : {})}
                            icon={glyph} showChevron={false} disabled={props.disabled} rightElement={end}
                            onPress={() => { setFocusKey(key); setTypedKey(key); }} />;
                    }
                    return (
                        <SectionContentRow key={key} leading={glyph}>
                            <View style={styles.item}>
                                <FieldTextInput testID={`${props.testID}.item.${index}`} value={value} onChangeText={text => { setTypedKey(key); update(index, text); }}
                                    onFocus={() => setTypedKey(key)} onBlur={() => { setTypedKey(current => current === key ? null : current); props.onCommit?.(); }}
                                    error={typedKey === key ? null : props.itemError?.(index) ?? null} editable={props.disabled !== true} accessibilityLabel={props.itemLabel(index + 1)}
                                    accessibilityHint={note} placeholder={props.itemPlaceholder} monospace={props.monospace} autoFocus={focusKey === key} style={styles.field} />
                                {end}
                            </View>
                            {last ? <Text variant="meta" style={styles.note}>{note}</Text> : null}
                        </SectionContentRow>
                    );
                })}
            </ItemGroup>
        );
    }

    return (
        <View style={styles.list}>
            {values.map((value, index) => {
                const key = keysRef.current[index]!;
                const last = index === values.length - 1;
                return (
                    <View key={key} style={styles.item}>
                        <FieldTextInput
                            testID={`${props.testID}.item.${index}`}
                            value={value}
                            onChangeText={(text) => update(index, text)}
                            onBlur={props.onCommit}
                            error={props.itemError?.(index) ?? null}
                            editable={props.disabled !== true}
                            accessibilityLabel={props.itemLabel(index + 1)}
                            placeholder={props.itemPlaceholder}
                            monospace={props.monospace}
                            autoFocus={focusKey === key}
                            returnKeyType={last ? 'next' : undefined}
                            onSubmitEditing={last && value.trim().length > 0 ? add : undefined}
                            style={styles.field}
                        />
                        {reorder && (['up', 'down'] as const).map(direction => {
                            const up = direction === 'up';
                            const label = up ? reorder.upLabel : reorder.downLabel;
                            const controlId = `${key}.${direction}`;
                            return <IconButton
                                key={direction}
                                testID={`${props.testID}.${direction}.${index}`}
                                iconName={up ? 'arrow-up' : 'arrow-down'}
                                variant="plain"
                                accessibilityLabel={`${label} · ${props.itemLabel(index + 1)}`}
                                tooltip={label}
                                disabled={props.disabled || (up ? index === 0 : last)}
                                controlRef={(control) => {
                                    if (control) moveControls.current.set(controlId, control);
                                    else moveControls.current.delete(controlId);
                                }}
                                onPress={() => move(index, index + (up ? -1 : 1), direction)}
                            />;
                        })}
                        <IconButton
                            testID={`${props.testID}.remove.${index}`}
                            iconName="x"
                            variant="plain"
                            accessibilityLabel={props.removeLabel(index + 1)}
                            tooltip={props.removeLabel(index + 1)}
                            disabled={props.disabled}
                            onPress={() => remove(index)}
                        />
                    </View>
                );
            })}
            <View style={styles.addRow}>
                <RoundButton
                    testID={`${props.testID}.add`}
                    size="small"
                    display="inverted"
                    title={props.addLabel}
                    leading={<Icon name="plus" size={14} color={theme.colors.text.secondary} />}
                    disabled={props.disabled}
                    onPress={add}
                />
            </View>
        </View>
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    list: {
        gap: 6,
    },
    item: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
    },
    field: {
        flex: 1,
        minWidth: 0,
    },
    note: {
        marginTop: theme.space.s4,
        color: theme.colors.text.secondary,
    },
    addRow: {
        flexDirection: 'row',
    },
}));
