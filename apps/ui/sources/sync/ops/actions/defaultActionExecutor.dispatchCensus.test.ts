import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { listActionSpecsForSurface } from '@happier-dev/protocol/actions/actionSpecs';
import { isUiMachineOwnedAdmissionAction } from './executeMachineActionAtDaemon';

it('has a dispatch path for every UI-declared Action', () => {
    const repo = new URL('../../../../../../', import.meta.url);
    const loader = fileURLToPath(new URL('packages/cli-common/registerSourceRuntime.mjs', repo));
    const audit = fileURLToPath(new URL('./defaultActionExecutor.dispatchCensus.mjs', import.meta.url));
    const native = listActionSpecsForSurface('ui').filter(spec => {
        // Placement conditional on user input remains provisional here.
        if (!spec.executionPlacementForInput) return isUiMachineOwnedAdmissionAction(spec.id, {});
        const parsed = spec.inputSchema.safeParse({});
        return parsed.success && isUiMachineOwnedAdmissionAction(spec.id, parsed.data);
    }).map(spec => spec.id);
    const output = execFileSync(process.execPath, ['--conditions=happier-source', '--import', loader, audit, JSON.stringify(native)], {
        cwd: fileURLToPath(repo), encoding: 'utf8',
    });
    const { counts, missing } = JSON.parse(output);
    expect(missing, JSON.stringify(counts)).toEqual([]);
});
