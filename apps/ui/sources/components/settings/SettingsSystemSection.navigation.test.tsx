import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { SettingsSystemSection } from './SettingsSystemSection';
import { SETTINGS_ROUTES } from './catalog/routes';
afterEach(standardCleanup);
describe('System Settings navigation producer', () => {
  it('keeps the System navigation event stable while invoking the latest report and route handlers', async () => {
    const router = { push: vi.fn() } as never;
    const firstReport = vi.fn();
    const latestReport = vi.fn();
    const navigate = vi.fn();
    const screen = await renderScreen(<SettingsSystemSection router={router} handleReportIssue={firstReport} />);
    const readNavigate = () => screen.root.find(node => node.props.groupId === 'groupSystem'
      && typeof node.props.onNavigate === 'function').props.onNavigate;
    const initial = readNavigate();
    for (let publication = 0; publication < 5; publication++) {
      await screen.update(<SettingsSystemSection router={router} handleReportIssue={latestReport} onNavigate={navigate} />);
      expect.soft(readNavigate()).toBe(initial);
    }
    initial(SETTINGS_ROUTES.reportIssue);
    initial(SETTINGS_ROUTES.features);
    expect(firstReport).not.toHaveBeenCalled();
    expect(latestReport).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith(SETTINGS_ROUTES.features);
  });
});
