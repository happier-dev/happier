import { act } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierTextField } from './Fields.js';

vi.mock('react-native', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-native')>(),
  Platform: { OS: 'ios', select: (values: { ios?: unknown; native?: unknown; default?: unknown }) =>
    values.ios ?? values.native ?? values.default },
  TextInput: 'TextInput',
}));

describe('HappierTextField native host ref', () => {
  it('mounts and publishes focus when the native input has no callable DOM listeners', async () => {
    // The native host exposes these properties without implementing DOM listener methods.
    const nativeInput = { focus: vi.fn(), addEventListener: undefined, removeEventListener: undefined };
    const controlRef = vi.fn();
    let renderer: ReactTestRenderer | undefined;
    try {
      await expect((async () => {
        await act(async () => {
          renderer = create(
            <HappierTextField
              label="Find a provider"
              appearance="search"
              value=""
              onChangeText={() => {}}
              controlRef={controlRef}
              theme={createSurfaceContext().theme}
            />,
            { createNodeMock: (element) => element.type === 'TextInput' ? nativeInput : null },
          );
        });
      })()).resolves.toBeUndefined();
      expect(controlRef).toHaveBeenLastCalledWith(nativeInput);
    } finally {
      await act(async () => { renderer?.unmount(); });
    }
  });
});
