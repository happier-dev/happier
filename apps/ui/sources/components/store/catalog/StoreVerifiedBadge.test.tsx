import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installPromptRegistriesCommonModuleMocks } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';
installPromptRegistriesCommonModuleMocks({ text: () => vi.importActual('@/text') });
const { StoreVerifiedBadge } = await import('./StoreVerifiedBadge');
afterEach(standardCleanup);

it('renders an accessible checkmark badge only for the public positive verification fact', async () => {
    const screen = await renderScreen(<StoreVerifiedBadge publisher={{ name: 'Ana', verification: 'happier-reviewed' }} testID="verified" />);
    expect(screen.findHostByTestId('verified')?.props.accessibilityLabel).toBe('Verified');
    expect(screen.findHostByTestId('verified.checkmark')).not.toBeNull();
    await screen.update(<StoreVerifiedBadge publisher={{ name: 'Ana' }} testID="verified" />);
    expect(screen.findHostByTestId('verified')).toBeNull();
    await screen.update(<StoreVerifiedBadge testID="verified" />);
    expect(screen.findHostByTestId('verified')).toBeNull();
});
