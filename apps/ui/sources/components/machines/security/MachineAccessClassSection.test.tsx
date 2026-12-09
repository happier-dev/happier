import * as React from 'react';
import { describe, expect, it } from 'vitest';
import type { MachineAccessClassV1 } from '@happier-dev/protocol/machines/machineAccessV1';

import { findTestInstanceByTypeWithProps, renderScreen } from '@/dev/testkit';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { Item } from '@/components/ui/lists/Item';
import { normalizePlainMachineRow } from '@/sync/domains/machines/normalizePlainMachineRow';
import { areStoredMachinesEqual } from '@/sync/store/domains/areStoredMachinesEqual';
import { t } from '@/text';
import { MachineAccessClassSection } from './MachineAccessClassSection';

/** The Machine as Sync holds it after hydrating the Home's row. */
function hydrate(accessClass?: MachineAccessClassV1) {
    return normalizePlainMachineRow(createPlainMachineRowFixture({ id: 'build-box', accountId: 'owner',
        machine: createMachineFixture({ id: 'build-box', ...(accessClass ? { accessClass } : {}) }) }));
}

async function renderAccessRow(accessClass?: MachineAccessClassV1) {
    const screen = await renderScreen(React.createElement(MachineAccessClassSection,
        { accessClass: hydrate(accessClass).accessClass, machineName: 'build-box' }));
    return findTestInstanceByTypeWithProps(screen, Item, { testID: 'machine-security-access-class' });
}

describe('Machine access class on Machine → Security', () => {
    it('shows the access class the Home projects for the Machine', async () => {
        expect((await renderAccessRow('restricted'))?.props.title).toBe(t('machineDetailPage.security.accessClassRestricted'));
        expect((await renderAccessRow('full'))?.props.title).toBe(t('machineDetailPage.security.accessClassFull'));
    });

    it('shows nothing when the Home does not project the class, never a guessed Restricted', async () => {
        expect(hydrate().accessClass).toBeUndefined();
        expect(await renderAccessRow()).toBeFalsy();
    });

    it('publishes a class change as a Machine change', () => {
        expect(areStoredMachinesEqual(hydrate('full'), hydrate('restricted'))).toBe(false);
    });
});
