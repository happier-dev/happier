import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolJsonValue, defineProtocolObject, defineProtocolString, defineProtocolUnion,
    projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';

import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { accountExecution, designAccountStorageAccess, designActions } from './designActions.js';
import { designMediaActions } from './designMediaActions.js';

/** The reads and edits of one Design. For a saved one the App needs nothing of the computer that asks. */
const reads: readonly string[] = [DESIGN_ACTION_IDS.read, DESIGN_ACTION_IDS.layers, DESIGN_ACTION_IDS.find];
const answered = new Map(Object.entries({ ...designActions, [DESIGN_ACTION_IDS.assetsAdd]: designMediaActions[DESIGN_ACTION_IDS.assetsAdd] })
    .filter(([localId, { approvalScope }]) => reads.includes(localId) || typeof approvalScope === 'object' && approvalScope.kind === 'artifact' && approvalScope.field === 'ref'));
const inputSchema = defineProtocolObject({ actionId: defineProtocolString({ minLength: 1 }), input: defineProtocolJsonValue() },
    { policy: 'additive-open/drop' });

function isSavedDesign(input: JsonValue) {
    const ref = typeof input === 'object' && input !== null && 'ref' in input ? input.ref : null;
    return typeof ref === 'object' && ref !== null && 'artifactId' in ref;
}

/** For a computer that can't open the person's encrypted Account: their own App reads the Design or makes the approved edit, with their access. */
export const designRequestDataActions = {
    [DESIGN_ACTION_IDS.requestData]: {
        title: 'Read or edit the Design a request asks for',
        description: 'The App runs this itself before a request to another computer.',
        surfaces: ['plugin'],
        scopes: ['global'],
        dangerLevel: 'safe',
        hostAccess: [designAccountStorageAccess.id],
        execution: { ...accountExecution, invokingUi: true, requestDataFor: { actions: [...answered.keys()] } },
        inputSchema,
        resultSchema: defineProtocolUnion([
            defineProtocolObject({ result: defineProtocolJsonValue() }, { policy: 'closed' }),
            defineProtocolObject({}, { policy: 'closed' }),
        ]),
        async run({ actionId, input }: ReturnType<typeof inputSchema.parse>, context: PluginAccountActionContext) {
            const action = answered.get(actionId);
            return action && isSavedDesign(input)
                ? { result: projectNativeJsonValueForTransport(await action.run(input, context)) } : {};
        },
    },
} as const;
