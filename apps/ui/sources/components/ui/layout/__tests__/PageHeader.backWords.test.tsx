import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { t } from '@/text';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks();

const { PageHeader, NavigationTitleChromeProvider } = await import('@/components/ui/layout/PageHeader');
const { NavigationBackChromeProvider } = await import('@/components/ui/layout/NavigationBackChrome');
const { usePageBackControl } = await import('@/components/ui/layout/usePageBackControl');

function Page(props: Readonly<{ words?: string; onBack: () => void }>) {
    const back = usePageBackControl('page.back', props.onBack, props.words);
    return (
        <NavigationBackChromeProvider control={back}>
            <PageHeader testID="page" title="New checkout" alwaysShowTitle alwaysShowBack navigationTitle="Test" />
        </NavigationBackChromeProvider>
    );
}

/** A phone's bar: what the page publishes as its Back, and the name the bar shows beside it. */
function PhoneBar(props: Readonly<{ children: React.ReactNode; onTitle: (title: string | null | undefined) => void }>) {
    const [back, setBack] = React.useState<React.ReactNode>(null);
    const publisher = React.useMemo(() => ({ setBack, setTitle: props.onTitle }), [props.onTitle]);
    return <>{back}<NavigationTitleChromeProvider showsTitle showsBack={false} publisher={publisher}>{props.children}</NavigationTitleChromeProvider></>;
}

describe('the words beside a page\'s Back', () => {
    afterEach(standardCleanup);

    it('names the place it leads to, seen and spoken, on the line above the title, and leads there', async () => {
        const onBack = vi.fn();
        const screen = await renderScreen(<Page words="A/B tests" onBack={onBack} />);
        expect(screen.getTextContent()).toContain('A/B tests');
        expect(screen.findByTestId('page.back')?.props.accessibilityLabel).toBe('A/B tests');
        expect(screen.findByTestId('page-back-line')).not.toBeNull();
        expect(screen.findByTestId('page-back-gutter')).toBeNull();
        await screen.pressByTestIdAsync('page.back');
        expect(onBack).toHaveBeenCalledOnce();
    });

    it('is the only name in a phone\'s bar', async () => {
        const onTitle = vi.fn();
        const screen = await renderScreen(<PhoneBar onTitle={onTitle}><Page words="A/B tests" onBack={() => {}} /></PhoneBar>);
        expect(screen.findByTestId('page.back')?.props.accessibilityLabel).toBe('A/B tests');
        expect(onTitle).toHaveBeenLastCalledWith(null);
    });

    it('stays the bare arrow without words, and the bar keeps its own name', async () => {
        const onTitle = vi.fn();
        const screen = await renderScreen(<PhoneBar onTitle={onTitle}><Page onBack={() => {}} /></PhoneBar>);
        expect(screen.findByTestId('page.back')?.props.accessibilityLabel).toBe(t('common.back'));
        expect(screen.getTextContent()).toBe('New checkout');
        expect(onTitle).toHaveBeenLastCalledWith('Test');
    });
});
