import type { ExecutionRunActionTransportOptions } from './types';

/** What the caller inherited, so the receiver can still tell a different choice in the request. */
export function projectInheritedRunProfile(opts?: ExecutionRunActionTransportOptions) {
  return {
    ...(opts?.approvalProfileId === undefined ? {} : { approvalProfileId: opts.approvalProfileId }),
    ...((opts?.runtimeAccountContext ?? opts)?.approvalProfileTeamOrGroupDerived ? { approvalProfileTeamOrGroupDerived: true as const } : {}),
  };
}

/** The context beside this request names an inherited profile; repeated in the request it would read as the caller's choice. */
export function withoutInheritedProfile(request: unknown, opts?: ExecutionRunActionTransportOptions): unknown {
  if (!opts?.approvalProfileInherited || !request || typeof request !== 'object') return request;
  const { approvalProfileId: _inherited, ...authored } = request as Readonly<Record<string, unknown>>;
  return authored;
}
