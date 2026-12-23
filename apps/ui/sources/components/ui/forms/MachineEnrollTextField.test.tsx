import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TextInput as WebTextInput } from 'react-native-web';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ View: 'View' });
});

/** The native host stub preserves props; the real web input turns them into what assistive technology reads. */
function inputAttribute(props: Record<string, unknown>, name: string): string | undefined {
    return new RegExp(`${name}="([^"]*)"`).exec(renderToStaticMarkup(<WebTextInput {...props} />))?.[1];
}

describe('MachineEnrollTextField', () => {
    it('associates labels and validation text with the input', async () => {
        const { MachineEnrollTextField } = await import('./MachineEnrollTextField');
        const screen = await renderScreen(<MachineEnrollTextField
            testID="endpoint"
            label="Endpoint"
            value="invalid"
            errorText="Enter a valid endpoint"
            onChangeText={() => {}}
        />);

        const input = screen.findByType('TextInput');
        expect(inputAttribute(input.props, 'aria-label')).toBe('Endpoint');
        expect(inputAttribute(input.props, 'aria-invalid')).toBe('true');
        expect(inputAttribute(input.props, 'aria-describedby')).toBe('endpoint-support');
        expect(screen.findByProps({ nativeID: 'endpoint-support' }).props.children).toBe('Enter a valid endpoint');
    });

    it('associates support text even when the caller has no test id', async () => {
        const { MachineEnrollTextField } = await import('./MachineEnrollTextField');
        const screen = await renderScreen(<MachineEnrollTextField
            label="Model IDs"
            value=""
            supportText="Enter one per line"
            onChangeText={() => {}}
        />);
        const describedBy = inputAttribute(screen.findByType('TextInput').props, 'aria-describedby');
        expect(describedBy).toBeTruthy();
        expect(screen.findByProps({ nativeID: describedBy }).props.children).toBe('Enter one per line');
    });

    it('announces a refusal as the shared field alert and keeps the help line where it was', async () => {
        const { MachineEnrollTextField } = await import('./MachineEnrollTextField');
        const screen = await renderScreen(<MachineEnrollTextField
            testID="endpoint"
            label="Endpoint"
            value="invalid"
            supportText="Where the host listens"
            errorText="Enter a valid endpoint"
            onChangeText={() => {}}
        />);

        expect(screen.findByTestId('endpoint.error')!.props.accessibilityRole).toBe('alert');
        expect(screen.findByTestId('endpoint.error')!.props.children).toBe('Enter a valid endpoint');
        expect(screen.findAll(node => node.props?.children === 'Where the host listens').length).toBeGreaterThan(0);
    });
});
