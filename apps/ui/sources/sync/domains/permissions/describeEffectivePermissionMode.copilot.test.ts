import { describe, expect, it } from 'vitest';
import { computeSessionConfigOptionControls } from '@happier-dev/agents';
import { MetadataSchema } from '@happier-dev/session-core/state';

import { describeEffectivePermissionMode } from './describeEffectivePermissionMode';

describe('Copilot native permissions', () => {
    it('shows the reported vendor preset separately from Happier approval and editable options', () => {
        const metadata = MetadataSchema.parse(JSON.stringify({
            path: '/project', host: 'host',
            sessionConfigOptionsV1: {
                v: 1, agentId: 'happier.agent.copilot/copilot', updatedAt: 1,
                configOptions: [
                    {
                        id: 'allow_all', name: 'Permissions', category: 'vendor-permission-mode', type: 'select',
                        currentValue: 'off', options: [{ value: 'off', name: 'Manual' }, { value: 'on', name: 'Allow All' }],
                    },
                    {
                        id: 'effort', name: 'Effort', type: 'select', currentValue: 'low',
                        options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
                    },
                ],
            },
            sessionConfigOptionOverridesV1: { v: 1, updatedAt: 2, overrides: { allow_all: { value: 'on', updatedAt: 2 } } },
        }));

        const description = describeEffectivePermissionMode({
            agentType: 'copilot', selectedMode: 'read-only', metadata, applyTiming: 'immediate',
        });
        expect(description.effectiveMode).toBe('read-only');
        expect(description.reasons).toContainEqual(expect.objectContaining({
            code: 'vendor_permission_mode_read_only', params: expect.objectContaining({ mode: 'Manual' }),
        }));
        expect(computeSessionConfigOptionControls({ agentId: 'copilot', metadata })?.map(control => control.option.id)).toEqual(['effort']);
    });
});
