import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { SheetDismissProvider } from '@/modal/components/card/sheetDragDismiss';
import { t } from '@/text';

import { NewAppDeployResultFooter } from './NewAppDeployResultFooter';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

it('stacks Done, the primary, above Open environment in the Own Server result sheet on a phone (DESIGN.md primary on top)', async () => {
    const screen = await renderScreen(
        <SheetDismissProvider isBottomSheet onDismiss={() => {}}>
            <NewAppDeployResultFooter
                openEnvironment={{ testID: 'open-environment', onPress: () => {} }}
                done={{ testID: 'done', onPress: () => {} }}
            />
        </SheetDismissProvider>,
    );
    const text = screen.getTextContent();
    const open = t('projects.deployments.openEnvironment');
    const done = t('common.done');
    expect(text).toContain(open);
    expect(text).toContain(done);
    expect(text.indexOf(done)).toBeLessThan(text.indexOf(open));
    await screen.unmount();
});
