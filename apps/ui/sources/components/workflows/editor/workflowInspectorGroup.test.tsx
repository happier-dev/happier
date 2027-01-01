import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { Text } from '@/components/ui/text/Text';
import { WorkflowInspectorGroup } from './workflowInspectorGroup';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
afterEach(standardCleanup);

it('reserves the effective-value summary for the closed settings group', async () => {
    const screen = await renderScreen(<WorkflowInspectorGroup
        groupId="agent" title="Agent" summary="Configured engine" attention={false} valueSet
        disclosure={new Map()} testID="settings-group"
    ><Text>Engine controls</Text></WorkflowInspectorGroup>);
    const text = () => screen.root.findAll((node) => typeof node.type === 'string' && String(node.type) === 'Text');
    expect(text().some((node) => node.children.includes('Configured engine'))).toBe(false);
    expect(text().some((node) => node.children.includes('Engine controls'))).toBe(true);
    await screen.update(<WorkflowInspectorGroup
        groupId="agent" title="Agent" summary="Configured engine" attention={false} valueSet
        disclosure={new Map([['agent', false]])} testID="settings-group"
    ><Text>Engine controls</Text></WorkflowInspectorGroup>);
    expect(text().some((node) => node.children.includes('Configured engine'))).toBe(true);
});

it('says what a step inherits on its one line, only while that line is closed', async () => {
    const group = (disclosure: ReadonlyMap<string, boolean>) => (<WorkflowInspectorGroup presentation="line"
        groupId="where" title="Inherited" summary="Session" attention={false} valueSet={false}
        disclosure={disclosure} testID="settings-group"
    ><Text>Place controls</Text></WorkflowInspectorGroup>);
    const screen = await renderScreen(group(new Map()));
    expect(screen.findByTestId('settings-group-summary')?.props.children).toBe('Session');
    const spoken = () => screen.findByTestId('settings-group-header')?.props.accessibilityValue;
    expect(spoken()).toEqual({ text: 'Session' });
    expect(screen.getTextContent()).not.toContain('Place controls');
    await screen.update(group(new Map([['where', true]])));
    expect(screen.findByTestId('settings-group-summary')).toBeNull();
    expect(spoken()).toBeUndefined();
    expect(screen.getTextContent()).toContain('Place controls');
});

it('does not open a closed group when a value arrives after the first render', async () => {
    // A late initialization (the contextual Agent seeding a new workflow) is not the person's intent.
    const group = (valueSet: boolean) => (<WorkflowInspectorGroup
        groupId="agent" title="Agent" summary="Configured engine" attention={false} valueSet={valueSet}
        disclosure={new Map()} testID="settings-group"
    ><Text>Engine controls</Text></WorkflowInspectorGroup>);
    const screen = await renderScreen(group(false));
    const text = () => screen.root.findAll((node) => typeof node.type === 'string' && String(node.type) === 'Text');
    expect(text().some((node) => node.children.includes('Configured engine'))).toBe(true);
    await screen.update(group(true));
    expect(text().some((node) => node.children.includes('Engine controls'))).toBe(false);
    expect(text().some((node) => node.children.includes('Configured engine'))).toBe(true);
});
