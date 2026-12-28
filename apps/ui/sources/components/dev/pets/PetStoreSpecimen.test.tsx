import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { PetStoreSpecimen } from './PetStoreSpecimen';

vi.mock('react-native', async () => {
    const { createMeasuredImageMock, createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Image: createMeasuredImageMock({ width: 1536, height: 1872 }) });
});

afterEach(standardCleanup);

describe('Pet Store development specimen', () => {
    it('shows Added without offering to apply a fixture pet to a real Bot', async () => {
        const screen = await renderScreen(<PetStoreSpecimen scene="states" />);
        expect(screen.findAllByTestId('pets.specimen.listing:added').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('pets.specimen.listing:useAsFace')).toHaveLength(0);
    });
});
