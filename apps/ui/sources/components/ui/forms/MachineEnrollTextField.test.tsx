import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ View: 'View' });
});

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
        expect(input.props.accessibilityLabel).toBe('Endpoint');
        expect(input.props.accessibilityState).toEqual(expect.objectContaining({ invalid: true }));
        expect(input.props.accessibilityDescribedBy).toBe('endpoint-support');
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
        const input = screen.findByType('TextInput');
        expect(input.props.accessibilityDescribedBy).toEqual(expect.any(String));
        expect(input.props.accessibilityDescribedBy.length).toBeGreaterThan(0);
        expect(screen.findByProps({ nativeID: input.props.accessibilityDescribedBy }).props.children)
            .toBe('Enter one per line');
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
