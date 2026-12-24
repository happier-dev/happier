import { afterEach, expect, it, vi } from 'vitest';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

import { useCrewLeadProblem } from './useCrewLeadProblem';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
afterEach(standardCleanup);

const presets = { profiles: [], hasCompleteData: false };
const crew = { startable: true, marks: [{ roleId: 'gone-role' }] };

it('says a Crew can’t start once its lead’s Role is known to be gone, never while Roles are still being read', async () => {
    const known = await renderHook(() => useCrewLeadProblem(presets, { entries: [], status: 'ready' }));
    expect(known.getCurrent()(crew)).toBe(t('crews.leadRoleGone'));
    expect(known.getCurrent()({ startable: true, marks: [{ label: 'Lead' }] })).toBeNull();
    const reading = await renderHook(() => useCrewLeadProblem(presets, { entries: [], status: 'loading' }));
    expect(reading.getCurrent()(crew)).toBeNull();
});
