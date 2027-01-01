import { expect, it } from 'vitest';

import { projectTargetActionApprovalInput, projectTargetActionApprovalOperandRows,
    resolveTargetActionConfirmationPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { pluginActionRequiresPresentUserIntent, readPluginActionCallerRefusal } from '@happier-dev/protocol/plugins/actions/invocation';
import { PluginActionContributionV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';

import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { DesignBuildPickedSaveInputV1Schema, DesignBuildSaveInputV1Schema } from '../artifacts/designBuildManifestV1.js';
import { manifest } from '../manifest.js';

const action = manifest.contributes.actions.find(action => action.id === DESIGN_ACTION_IDS.builtDelete)!;
const designArtifactRef = { serverId: 'home', artifactId: 'design' };

it('lets a Session agent request the ordinary destructive approval and asks the person in the App too', () => {
    const input = { designArtifactRef, number: 3 };
    expect.soft(readPluginActionCallerRefusal(action, { surface: 'mcp', invocationAuthority: 'account_automation' })).toBeNull();
    expect.soft(pluginActionRequiresPresentUserIntent(action, 'mcp', input, 'account_automation')).toBe(true);
    expect.soft(pluginActionRequiresPresentUserIntent(action, 'ui', input, 'present_user')).toBe(true);
    expect.soft(action).toMatchObject({ dangerLevel: 'destructive', irreversible: true });
});

it.each([3, 17])('names the exact Built %i and its Design in the confirmation', number => {
    const projection = projectTargetActionApprovalInput({ designArtifactRef, number }, [])!;
    const confirmed = resolveTargetActionConfirmationPresentation(action.confirmation, projection)!;
    expect.soft(resolvePluginLocalizedStringV2Text(confirmed.title)).toBe(`Delete Built ${number}`);
    expect(projectTargetActionApprovalOperandRows(projection, confirmed.inputFields ?? [])).toContainEqual(
        expect.objectContaining({ title: 'Design', reference: { kind: 'artifact', id: 'design' } }));
});

it('keeps a confidential number out of a contributed confirmation title', () => {
    const input = { designArtifactRef, number: 3 };
    expect(PluginActionContributionV2Schema.safeParse({ ...action, secretInputPaths: ['number'] }).success).toBe(false);
    const projection = projectTargetActionApprovalInput(input, ['number']);
    const confirmed = resolveTargetActionConfirmationPresentation(action.confirmation, projection)!;
    expect(resolvePluginLocalizedStringV2Text(confirmed.title)).toBe('Delete Built');
});

it('advertises Save Build for the App, CLI and Session agents, and keeps reading and deleting Builds in the App', () => {
    const advertised = (id: string) => manifest.contributes.actions.find(action => action.id === id)?.surfaces;
    expect(advertised(DESIGN_ACTION_IDS.builtSave)).toEqual(['ui', 'cli', 'mcp', 'agent', 'plugin']);
    for (const id of [DESIGN_ACTION_IDS.builtList, DESIGN_ACTION_IDS.builtRead, DESIGN_ACTION_IDS.builtDelete]) {
        expect(advertised(id)).toContain('ui');
    }
});

it.each(['cli', 'agent', 'mcp'] as const)('requires the ordinary Save Build confirmation from %s', surface => {
    const save = PluginActionContributionV2Schema.parse(manifest.contributes.actions?.find(action => action.id === DESIGN_ACTION_IDS.builtSave));
    const input = { designArtifactRef, sessionId: 'capture-session' };
    expect(readPluginActionCallerRefusal(save, { surface, invocationAuthority: 'account_automation' })).toBeNull();
    expect(pluginActionRequiresPresentUserIntent(save, surface, input, 'account_automation')).toBe(true);
    const presentation = resolveTargetActionConfirmationPresentation(save.confirmation, projectTargetActionApprovalInput(input, [])!)!;
    expect(resolvePluginLocalizedStringV2Text(presentation.title)).toBe('Save Build?');
});

it('offers Add a picture to a person in the App, without Session access', () => {
    const picture = PluginActionContributionV2Schema.parse(manifest.contributes.actions?.find(action => action.id === DESIGN_ACTION_IDS.builtAddPicture));
    expect(resolvePluginLocalizedStringV2Text(picture.title)).toBe('Add a picture');
    expect(picture.surfaces).toEqual(['ui', 'plugin']);
    expect(picture.personOnly).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(picture, 'ui', undefined, 'present_user')).toBe(false);
    expect(picture.scopes).toEqual(['global']);
    expect(picture.changesAccount).toBe(true);
    expect(picture.approvalScope).toEqual({ kind: 'artifact', field: 'designArtifactRef' });
    expect(picture.sessionTarget).toBeUndefined();
    expect(picture.hostAccess ?? []).toEqual([]);
});

it('rejects a picked picture as input to the agent and CLI Save Build Action', () => {
    const input = DesignBuildPickedSaveInputV1Schema.parse({
        designArtifactRef, requestId: '11111111-1111-4111-8111-111111111111',
        pickedPicture: { width: 1, height: 1, mime: 'image/png', data: 'iVBORw0KGgo=' },
        reference: { kind: 'saved', number: 1, viewId: 'phone' },
    });
    expect(DesignBuildSaveInputV1Schema.safeParse(input).success).toBe(false);
});
