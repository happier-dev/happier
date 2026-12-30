import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installPromptRegistriesCommonModuleMocks } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';
installPromptRegistriesCommonModuleMocks({ text: () => vi.importActual('@/text') });
const { StoreVerifiedBadge, storePublisherLine } = await import('./StoreVerifiedBadge');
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

it('puts the check directly after the verified name and leaves every other line as plain text', () => {
    const ana = { name: 'Ana Ruiz', verification: 'happier-reviewed' } as const;
    const line = storePublisherLine(ana, 'Ana Ruiz · 1.2k uses', 'verified') as React.ReactElement<{ children: React.ReactNode }>;
    const [name, check, rest] = React.Children.toArray(line.props.children) as React.ReactElement<{ children?: React.ReactNode; testID?: string }>[];
    expect(name?.props.children).toBe('Ana Ruiz');
    expect(check?.props.testID).toBe('verified');
    expect(rest?.props.children).toBe('· 1.2k uses');
    expect(storePublisherLine({ name: 'Ana Ruiz' }, 'Ana Ruiz · 1.2k uses')).toBe('Ana Ruiz · 1.2k uses');
    expect(storePublisherLine(ana, 'Happier catalog')).toBe('Happier catalog');
});
