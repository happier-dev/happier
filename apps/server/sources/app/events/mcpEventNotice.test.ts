import { expect, it, vi } from 'vitest';
import { AUTOMATION_RUN_TERMINAL_STATES } from '@/app/automations/automationTypes';
import { MCP_EVENT_NOTICE, registerMcpEventNoticeHandler } from './mcpEventNotice';

it('passes on every way a Run can end that another server of the Home reports', () => {
    const receive = vi.fn();
    const io = { on: vi.fn(), off: vi.fn() };
    registerMcpEventNoticeHandler(io, receive);
    const handler = io.on.mock.calls.find(([name]) => name === MCP_EVENT_NOTICE)![1] as (raw: unknown) => void;
    const ends = AUTOMATION_RUN_TERMINAL_STATES.filter(state => state !== 'skipped');
    for (const outcome of ends) handler({ name: 'run.finished', accountId: 'a', runId: 'r', outcome, occurredAt: 1 });
    expect(receive.mock.calls.map(([notice]) => notice.outcome)).toEqual(ends);
});
