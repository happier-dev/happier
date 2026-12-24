import { z } from 'zod/mini';
import { invalidActionOutputFailure, withActionFailureDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { log } from '@/utils/logging/log';
import type { DeploymentSourceAdmission } from './deploymentAdmission';

/** Source admission already owns disclosure of this exact presentation metadata. */
export function projectDeploymentSourcePresentation(source: DeploymentSourceAdmission['source']): Pick<DeploymentSourceAdmission['source'], 'id' | 'name'> {
    return { id: source.id, name: source.name };
}

/** Presentation lists omit invalid stored rows; detail and mutation projections remain strict. */
export function projectDeploymentListRow<T>(header: Readonly<{ parse: (value: unknown) => unknown }>, project: () => T): T | null {
    try {
        const row = project();
        // The response schema refuses the whole page for one damaged stored row, so it is omitted here.
        header.parse(row);
        return row;
    }
    catch (error) {
        if (error instanceof z.core.$ZodError) {
            const phase = 'deployment.list.projection';
            withActionFailureDiagnostic(invalidActionOutputFailure(error, phase, undefined, { issuePaths: 'omit' }),
                { phase, causeKind: 'incomplete' }, diagnostic => log({ module: 'deployments', diagnostic }));
            return null;
        }
        throw error;
    }
}
