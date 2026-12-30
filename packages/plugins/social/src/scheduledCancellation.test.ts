import { PluginError } from '@happier-dev/plugin-sdk';
import { getActionSpec } from '@happier-dev/plugin-sdk/actions';
import { expect, it } from 'vitest';

import { SOCIAL_ACTIONS } from './actionIds.js';
import { harness, schedulePost } from './scheduled.test-support.js';

it.each(['approved', 'declined'] as const)(
    'cancels the post while timer disable waits and stays cancelled when %s', async decision => {
        const fixture = harness();
        const { scheduledPostId, automationId } = await schedulePost(fixture);
        const fireInput = fixture.automations.get(automationId)!.inputs;
        const execute = fixture.trigger.getMockImplementation()!;
        let approveDisable: (() => Promise<unknown>) | undefined;
        fixture.trigger.mockImplementation((id, input, options) => {
            if (id !== 'workflow.trigger.update') return execute(id, input, options);
            const update = getActionSpec(id).inputSchema.parse(input);
            if (update.patch.enabled !== false) return execute(id, input, options);
            approveDisable = () => execute(id, update, options);
            return Promise.resolve({ kind: 'approval_request_created', artifactId: 'disable-approval', actionId: id });
        });

        const host = await fixture.actionHost();
        try {
            await expect.soft(host.invokeAction(SOCIAL_ACTIONS.scheduledCancel, { scheduledPostId }, fixture.context(1999)))
                .resolves.toEqual({ scheduledPostId, cancelled: true, automationError: { code: 'approval_required' } });
            expect(fixture.automations.get(automationId)?.enabled).toBe(true);
            expect.soft((await fixture.store.get(scheduledPostId))?.value.outcome).toEqual({ status: 'cancelled' });

            await expect.soft(host.invokeAction(SOCIAL_ACTIONS.scheduledPublish, fireInput, fixture.context(2000, true)))
                .resolves.toEqual({ status: 'cancelled' });
            expect.soft(fixture.calls).toHaveLength(0);

            expect(approveDisable).toBeDefined();
            // The workflow host replays only the timer update on approval. A decline leaves it enabled.
            if (decision === 'approved') await approveDisable!();
            expect(fixture.automations.get(automationId)?.enabled).toBe(decision === 'declined');
            expect((await fixture.store.get(scheduledPostId))?.value.outcome).toEqual({ status: 'cancelled' });
        } finally {
            await host.dispose();
        }
    },
);

it.each(['approval_rejected', 'automation_revision_conflict'])(
    'reports a timer disable refusal beside the cancellation receipt (%s)', async code => {
        const fixture = harness();
        const { scheduledPostId, automationId } = await schedulePost(fixture);
        const execute = fixture.trigger.getMockImplementation()!;
        fixture.trigger.mockImplementation((id, input, options) => {
            if (id === 'workflow.trigger.update') throw new PluginError({ code });
            return execute(id, input, options);
        });

        const host = await fixture.actionHost();
        try {
            await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledCancel, { scheduledPostId }, fixture.context(1999)))
                .resolves.toEqual({ scheduledPostId, cancelled: true, automationError: { code } });
            expect(fixture.automations.get(automationId)?.enabled).toBe(true);
            expect((await fixture.store.get(scheduledPostId))?.value.outcome).toEqual({ status: 'cancelled' });
        } finally {
            await host.dispose();
        }
    },
);
