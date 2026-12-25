import React from 'react';
import { describe, expect, it } from 'vitest';
import { withItemGroupDividers } from './ItemGroup.dividers';
import { ItemGroupRowPositionProvider } from './ItemGroupRowPosition';

type FragmentProps = {
    children?: React.ReactNode;
};

function TestItem(_props: { id: string; showDivider?: boolean }) {
    return null;
}

function collectShowDividers(node: React.ReactNode): Array<boolean | undefined> {
    const values: Array<boolean | undefined> = [];

    const walk = (n: React.ReactNode) => {
        React.Children.forEach(n, (child) => {
            if (!React.isValidElement(child)) return;
            if (child.type === React.Fragment) {
                const fragment = child as React.ReactElement<FragmentProps>;
                walk(fragment.props.children);
                return;
            }
            if (child.type === ItemGroupRowPositionProvider) {
                const provider = child as React.ReactElement<{ children?: React.ReactNode }>;
                walk(provider.props.children);
                return;
            }
            if (child.type === TestItem) {
                const element = child as React.ReactElement<{ showDivider?: boolean }>;
                values.push(element.props.showDivider);
                return;
            }
            // Ignore other element types.
        });
    };

    walk(node);
    return values;
}

function collectRowPositions(node: React.ReactNode): Array<{ isFirst: boolean; isLast: boolean }> {
    const values: Array<{ isFirst: boolean; isLast: boolean }> = [];
    React.Children.forEach(node, (child) => {
        if (!React.isValidElement(child) || child.type !== ItemGroupRowPositionProvider) return;
        const provider = child as React.ReactElement<{
            value: { isFirst: boolean; isLast: boolean };
        }>;
        values.push(provider.props.value);
    });
    return values;
}

describe('withItemGroupDividers', () => {
    it('drops primitive children that would become invalid View text nodes', () => {
        expect(withItemGroupDividers(null)).toBe(null);
        expect(withItemGroupDividers(undefined)).toBe(null);
        expect(withItemGroupDividers('text-only')).toBe(null);

        const children = React.createElement(
            React.Fragment,
            null,
            '\n    ',
            React.createElement(TestItem, { id: 'a' }),
            ' ',
            React.createElement(TestItem, { id: 'b' }),
            0,
        );

        const processed = withItemGroupDividers(children);
        expect(collectShowDividers(processed)).toEqual([true, false]);
    });

    it('treats fragment children as part of the divider sequence', () => {
        const children = React.createElement(
            React.Fragment,
            null,
            React.createElement(TestItem, { id: 'a' }),
            React.createElement(
                React.Fragment,
                null,
                React.createElement(TestItem, { id: 'b' }),
                React.createElement(TestItem, { id: 'c' }),
            ),
        );

        const processed = withItemGroupDividers(children);
        expect(collectShowDividers(processed)).toEqual([true, true, false]);
    });

    it('preserves explicit showDivider={false} overrides', () => {
        const children = React.createElement(
            React.Fragment,
            null,
            React.createElement(TestItem, { id: 'a', showDivider: false }),
            React.createElement(TestItem, { id: 'b' }),
            React.createElement(TestItem, { id: 'c' }),
        );

        const processed = withItemGroupDividers(children);
        expect(collectShowDividers(processed)).toEqual([false, true, false]);
    });

    it('never renders a divider on the final row even when explicitly requested', () => {
        const children = React.createElement(
            React.Fragment,
            null,
            React.createElement(TestItem, { id: 'a', showDivider: true }),
            React.createElement(TestItem, { id: 'b', showDivider: true }),
        );

        const processed = withItemGroupDividers(children);
        expect(collectShowDividers(processed)).toEqual([true, false]);
    });

    it('continues dividers and row positions across virtualized group segments', () => {
        const firstSegment = withItemGroupDividers(
            React.createElement(TestItem, { id: 'a' }),
            { first: true, last: false },
        );
        const lastSegment = withItemGroupDividers(
            React.createElement(TestItem, { id: 'b' }),
            { first: false, last: true },
        );

        expect(collectShowDividers(firstSegment)).toEqual([true]);
        expect(collectShowDividers(lastSegment)).toEqual([false]);
        expect(collectRowPositions(firstSegment)).toEqual([{ isFirst: true, isLast: false, ruled: true }]);
        expect(collectRowPositions(lastSegment)).toEqual([{ isFirst: false, isLast: true, ruled: false }]);
    });
});
