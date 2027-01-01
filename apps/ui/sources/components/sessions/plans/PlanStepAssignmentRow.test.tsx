import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import type { PlanCardStep } from './planCardModel';
import { PlanCard } from './PlanCard';
import { PlanStepAssignmentRow } from './PlanStepAssignmentRow';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(async () => { await standardCleanup(); });

const SAM = { kind: 'person', id: 'sam', name: 'Sam' } as const;
const BOT = { kind: 'bot', id: 'studio', name: 'Studio Bot' } as const;

function renderRow(step: Partial<PlanCardStep>) {
    return renderScreen(<PlanStepAssignmentRow step={{ id: 'email', title: 'Draft the email', ...step }} />);
}

describe('PlanStepAssignmentRow', () => {
    it('says why a person was not asked, that they can open the Task already, and tries that step again', async () => {
        const retryAssignment = vi.fn(async () => {});
        const screen = await renderRow({ who: SAM, retryAssignment,
            assignment: { kind: 'refused', reason: 'task_version_conflict', grantApplied: true } });
        const words = screen.getTextContent();
        expect(words).toContain('Sam wasn’t asked.');
        expect(words).toContain('Something else changed these tasks at the same time.');
        expect(words).toContain('Sam can already open the task.');
        await screen.pressByTestIdAsync('plan-step-assignment-retry:email');
        expect(retryAssignment).toHaveBeenCalledOnce();
    });

    it('sends a Bot step that waits for another one to its Task', async () => {
        const openTask = vi.fn();
        const screen = await renderRow({ who: BOT, openTask, assignment: { kind: 'blocked', reason: 'blocker_not_terminal' } });
        expect(screen.getTextContent()).toContain('Start it from its task');
        await screen.pressByTestIdAsync('plan-step-assignment-open:email');
        expect(openTask).toHaveBeenCalledOnce();
    });

    it('shows no Ask status after a step was given to You', async () => {
        const screen = await renderRow({ who: { kind: 'person', id: 'self', name: 'You', self: true }, assignment: { kind: 'given' } });
        expect(screen.getTextContent()).toBe('');
    });

    it('says nothing before the step was given', async () => {
        expect((await renderRow({ who: SAM })).getTextContent()).toBe('');
    });

    it('names the people who help in the card, and starting then saves too', async () => {
        const render = (who: PlanCardStep['who']) => renderScreen(<PlanCard model={{
            lead: { mark: null, name: 'Claude' }, state: { kind: 'waiting' }, primary: 'start', options: [], onStart: () => {}, onSave: () => {},
            content: { text: '', groups: [], watchOut: [], checks: [], steps: [
                { id: 'page', title: 'Update the sale page', who: BOT }, { id: 'email', title: 'Draft the email', who }] },
        }} />);
        const withSam = (await render(SAM)).getTextContent();
        expect(withSam).toContain('Claude leads, 1 agent and Sam help');
        expect(withSam).toContain('Save and start');
        const withYou = (await render({ kind: 'person', id: 'self', name: 'You', self: true })).getTextContent();
        expect(withYou).toContain('Claude leads, 1 agent and you help');
        expect(withYou).toContain('Save and start');
        const withoutPeople = (await render(BOT)).getTextContent();
        expect(withoutPeople).toContain('Claude leads, 2 agents help');
        expect(withoutPeople).toContain('Start work');
    });

    it('shows the steps nobody has yet on the folded card, and the check only once all are given', async () => {
        const retryAssignment = vi.fn(async () => {});
        const render = (assignment: PlanCardStep['assignment']) => renderScreen(<PlanCard testID="plan" model={{
            lead: { mark: null, name: 'Claude' }, state: { kind: 'started' }, primary: 'start', options: [],
            content: { text: '', groups: [], watchOut: [], checks: [], steps: [
                { id: 'page', title: 'Update the sale page', who: SAM, assignment: { kind: 'given' } },
                { id: 'email', title: 'Draft the email', who: BOT, assignment, retryAssignment }] },
        }} />);
        const marks = (screen: Awaited<ReturnType<typeof render>>) => screen.findAll(node => node.props.name === 'check-circle').length;
        const refused = await render({ kind: 'refused', reason: 'session_input_unauthorized', grantApplied: false });
        expect(refused.getTextContent()).toContain('Draft the email');
        expect(refused.getTextContent()).toContain('Studio Bot hasn’t started.');
        expect(refused.getTextContent()).not.toContain('Update the sale page');
        expect(marks(refused)).toBe(0);
        await refused.pressByTestIdAsync('plan-step-assignment-retry:email');
        expect(retryAssignment).toHaveBeenCalledOnce();
        const given = await render({ kind: 'given' });
        expect(given.getTextContent()).not.toContain('Draft the email');
        expect(marks(given)).toBeGreaterThan(0);
    });
});
