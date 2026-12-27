import { describe, expect, it } from 'vitest';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import type { OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { machinePresetEditContinuationDraft } from '@/sync/domains/machines/presets/machinePresetEditDraft';
import { projectAddToPresetChoices } from './storePresetDoor';

const chrome = { kind: 'softwareRecipe' as const, selection: { ref: { pluginId: 'tools.browsers', recipeId: 'chrome', revision: '2' }, inputs: {} } };
const kuma = { kind: 'app' as const, definition: { name: 'Status page', project: { kind: 'create' as const }, bindings: [],
    definition: { from: 'catalogApp' as const, templateRef: { sourceId: 'catalog', itemId: 'uptime-kuma', version: '2.0.2',
        ref: { kind: 'version' as const, version: '2.0.2' } } } } };
const preset = (id: string, items: NonNullable<ManagedMachinePresetContentV1['setup']>['items']): OpenedManagedMachinePresetV1 =>
    createPlainManagedMachinePresetFixture({ homeId: 'srv', id, revision: 1, name: id,
        owner: { kind: 'account', accountId: 'a' }, setup: { items } }).opened;

describe('projectAddToPresetChoices', () => {
    it('marks only an exact recipe selection as already in the preset', () => {
        const rows = [preset('research', [{ ...chrome, selection: { ...chrome.selection, ref: { ...chrome.selection.ref, revision: '1' } } }]), preset('inputs', [{ ...chrome, selection: { ...chrome.selection, inputs: { channel: 'beta' } } }]), preset('exact', [chrome]), preset('shop', [])];
        const choices = projectAddToPresetChoices(rows.map(p => ({ serverId: 's1', preset: p })), chrome);
        expect(choices.map(c => [c.preset.id, c.contains])).toEqual([['research', false], ['inputs', false], ['exact', true], ['shop', false]]);
        for (const choice of choices.slice(0, 2)) {
            expect(machinePresetEditContinuationDraft({ item: chrome, draft: { name: choice.preset.name, setup: choice.preset.setup }, onReturn() {} }))
                .toMatchObject({ ok: false, errorCode: 'machine_setup_conflict' });
        }
    });
    it('allows choosing an App at a different pin while disabling the exact selection', () => {
        const pinned = { ...kuma, definition: { ...kuma.definition, definition: { ...kuma.definition.definition,
            templateRef: { ...kuma.definition.definition.templateRef, version: '1.9.0' } } } };
        const choices = projectAddToPresetChoices([{ serverId: 's1', preset: preset('ops', [pinned]) }, { serverId: 's1', preset: preset('web', [chrome]) }, { serverId: 's1', preset: preset('exact', [kuma]) }], kuma);
        expect(choices.map(c => [c.preset.id, c.contains])).toEqual([['ops', false], ['web', false], ['exact', true]]);
        expect(machinePresetEditContinuationDraft({ item: kuma, draft: { name: 'ops', setup: choices[0]?.preset.setup }, onReturn() {} }))
            .toMatchObject({ ok: false, errorCode: 'machine_setup_conflict' });
    });
});
