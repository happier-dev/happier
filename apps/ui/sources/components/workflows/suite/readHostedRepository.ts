import {
    ScmHostingRepositoryGetResponseV1Schema,
    type ScmCredentialFreeRepositorySelectorV1,
    type ScmHostingRepositoryGetResponseV1,
} from '@happier-dev/protocol/scm/repositoryClone';

import { readProjectSourceAddressMachines } from '@/components/projects/sources/projectSourceAddressMachines';
import { selectProjectSourceMachine } from '@/components/projects/sources/resolveProjectSourceAddress';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';

export type ReadHostedRepository = (selector: ScmCredentialFreeRepositorySelectorV1, signal: AbortSignal) => Promise<ScmHostingRepositoryGetResponseV1>;

/** What source control says about a repository, asked on the computer that Home reads repositories with. */
export function readHostedRepository(scope: ServerAccountScope): ReadHostedRepository {
    return async (selector, signal) => {
        const machine = selectProjectSourceMachine(scope, readProjectSourceAddressMachines(scope.serverId));
        if (machine === undefined) return { success: true, kind: 'unknown' };
        const outcome = await scopedHomeActionExecutor(scope)('scm.hostingRepository.get', { selector }, {
            surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId, externalActionTarget: { kind: 'machine', machineId: machine.id }, signal,
        });
        const answer = outcome.ok ? ScmHostingRepositoryGetResponseV1Schema.safeParse(outcome.result) : null;
        return answer?.success ? answer.data : { success: false, kind: 'failed', code: 'repository_unavailable' };
    };
}
