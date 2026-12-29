import { expect, it } from 'vitest';
import { applyMachineSetupEffectPlan, type MachineSetupBackend } from '@happier-dev/cli-common/machineSetup';
import { MachineRecipeSelectionV1Schema, MachineRecipeV1Schema, type MachineSetupStepObservationV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import { machineSetupItemKeyV1, reviewMachineSetupSourceChangeV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { auditLogging } from '../../../../../packages/plugins/machine-recipes/src/auditLogging';
import { BACKUP_RECEIVER_RECIPE } from '../../../../../packages/plugins/machine-recipes/src/backupReceiver';
import { boundedJournal } from '../../../../../packages/plugins/machine-recipes/src/boundedJournal';
import { coder } from '../../../../../packages/plugins/machine-recipes/src/coder';
import { sshFail2ban } from '../../../../../packages/plugins/machine-recipes/src/sshFail2ban';
import { sshHardening } from '../../../../../packages/plugins/machine-recipes/src/sshHardening';
import { observeMachineSetupInitialPresence } from './initialPresence';
import { prepareMachineRecipeProgramV1 } from './prepareMachineRecipeProgram';
import { prepareMachineSetupRemovalsV1 } from './prepareMachineSetupRemovals';

const connection = { host: 'backup.example.test', address: '192.0.2.1' };
const administrator = { ...connection, username: 'operator' };
const scenarios = [
    { id: 'bounded-journal', declaration: boundedJournal, inputs: { maximumUse: '1G' }, removed: ['journal-policy'], retained: ['journal-directory'], handler: 'systemd-journald.service' },
    { id: 'backup-receiver', declaration: BACKUP_RECEIVER_RECIPE, inputs: { username: 'receiver', chrootPath: '/backup/receiver',
        repositoryPath: '/backup/receiver/repository', senderPublicKey: 'ssh-ed25519 YWJj', connection, administrator, sshServiceUnit: 'ssh.service' },
        removed: ['receiver-account', 'sender-key', 'receiver-ssh-policy'], retained: ['receiver-chroot', 'receiver-repository', 'sender-key-directory'], handler: 'ssh.service' },
    { id: 'audit-logging', declaration: auditLogging, inputs: { profile: 'host-security' },
        removed: ['audit-policy', ...Array.from({ length: 5 }, (_, index) => `audit-remove-${index}`)], retained: ['audit-service'] },
    { id: 'coder', declaration: coder, inputs: { accessUrl: 'https://coder.example.test' }, removed: ['server'], retained: ['install', 'config', 'docker-access'] },
    { id: 'ssh-hardening', declaration: sshHardening, inputs: { administrator, currentPort: 22, sshServiceUnit: 'ssh.service' },
        removed: ['ssh-policy'], retained: [], handler: 'ssh.service' },
    { id: 'ssh-fail2ban', declaration: sshFail2ban, inputs: { port: 22, maxRetry: 4, findTime: 60, banTime: 60,
        recidiveMaxRetry: 4, recidiveFindTime: 120, recidiveBanTime: 120 },
        removed: ['ssh-jails'], retained: ['fail2ban-service'], handler: 'fail2ban.service' },
];

it.each(scenarios)('applies and removes fresh $id while retaining prerequisites and protecting earlier origins', async scenario => {
    const recipe = MachineRecipeV1Schema.parse({ id: scenario.id, ...scenario.declaration });
    const pluginId = 'happier.machine.recipes';
    const selection = MachineRecipeSelectionV1Schema.parse({ ref: { pluginId, recipeId: recipe.id, revision: recipe.revision }, inputs: scenario.inputs });
    const item = { kind: recipe.software ? 'softwareRecipe' as const : 'setupRecipe' as const, selection };
    const itemKey = machineSetupItemKeyV1(item);
    const currentSources = [{ kind: 'direct' as const, setup: { items: [item] } }];
    const proposedSources = [{ kind: 'direct' as const, setup: {} }];
    const present = new Set(scenario.retained);
    const mutations: string[] = [];
    const handlers: string[] = [];
    const removed = new Set<string>();
    let modifiedFile: string | undefined;
    let origin: 'fresh' | 'present' | 'unknown' = 'fresh';
    let auditInstalled = scenario.id !== 'audit-logging';

    // Simulate the native OS only. Declaration expansion, reviewed Plan, the
    // effect interpreter, stored first presence and detachment all use their real owners.
    const backend: MachineSetupBackend = {
        async observe(step): Promise<MachineSetupStepObservationV1> {
            if (step.kind === 'package') {
                const available = step.manager === 'apt';
                const installed = available && auditInstalled;
                return { stepId: step.id, status: available ? (step.state === 'absent') === installed ? 'drifted' : 'satisfied' : 'unsupported',
                    ...(!available ? { reason: 'required_fact_unavailable' } : {}),
                    facts: { manager: step.manager, ...(!available ? { requiredFact: 'packageManager' } : {}), packages: step.packages.map(pkg => ({ ...pkg, present: installed })) } };
            }
            if (!auditInstalled && (step.id === 'audit-kernel' || step.id === 'audit-load')) return {
                stepId: step.id, status: 'unsupported', reason: 'required_fact_unavailable',
                facts: { requiredFact: 'commandExecutable', executable: 'auditctl' },
            };
            if (step.kind === 'serviceUnit' && step.id !== 'server') return {
                stepId: step.id, status: 'satisfied', facts: { present: true },
            };
            if (step.kind === 'coderPackage' || step.kind === 'group' || step.id === 'audit-kernel') return {
                stepId: step.id, status: 'satisfied', facts: { present: true },
            };
            const id = step.kind === 'command' && 'kind' in step.check && step.check.kind === 'audit' ? 'audit-load' : step.id;
            const removing = ('state' in step && step.state === 'absent') ||
                (step.kind === 'serviceUnit' && step.id === 'server' && !step.running) ||
                (step.kind === 'command' && 'kind' in step.check && step.check.kind === 'audit' && step.check.state === 'absent');
            if (removing && step.id === modifiedFile) return {
                stepId: step.id, status: 'unavailable', reason: 'foreign_effect_conflict', facts: { present: true },
            };
            const isPresent = !removed.has(step.id) && (present.has(id) || origin === 'present' && scenario.removed.includes(id));
            return { stepId: step.id, status: isPresent !== removing ? 'satisfied' : 'drifted',
                facts: origin === 'unknown' && (scenario.removed.includes(id) || id === 'audit-load') ? {} : { present: isPresent } };
        },
        async apply(step) {
            mutations.push(step.id);
            if (step.kind === 'package' && step.manager === 'apt') auditInstalled = true;
            if (scenario.removed.includes(step.id) && (('state' in step && step.state === 'absent')
                || step.kind === 'serviceUnit' && !step.running || step.id.startsWith('audit-remove-'))) removed.add(step.id);
            else present.add(step.id);
        },
        async onChange(service) { handlers.push(service.unit); },
    };
    const prepare = () => prepareMachineRecipeProgramV1({ recipe, selection, program: 'steps', machineId: 'target', desiredRevision: 1, backend });
    const apply = async () => {
        const plan = await prepare();
        if (!plan) throw new Error('Expected setup plan');
        const result = await applyMachineSetupEffectPlan({ plan, backend });
        expect(result.status).toBe('applied');
        return { sourceIndex: 0, itemIndex: 0, plan, initialPresence: result.initialPresence?.[0] };
    };
    const fresh = await apply();
    const sourceFacts = observeMachineSetupInitialPresence(currentSources, [fresh]);
    const detach = (facts: typeof sourceFacts) => reviewMachineSetupSourceChangeV1({
        currentSources, currentSourceFacts: facts, proposedSources, removeItemKeys: [itemKey],
    });
    const review = detach(sourceFacts);
    expect(review).toMatchObject({ ok: true, detached: [{ initialPresence: 'absent', selected: true }] });
    if (!review.ok) throw new Error('Expected fresh native absence');
    const removal = () => prepareMachineSetupRemovalsV1({ recipes: [{ id: `${pluginId}/${recipe.id}`, pluginId, pluginVersion: '1.0.0', definition: recipe }],
        machineId: 'target', desiredRevision: 2, backend, detached: review.detached });
    if (scenario.id.startsWith('ssh-')) {
        modifiedFile = scenario.removed[0];
        expect(await removal()).toMatchObject({ ok: false, errorCode: 'remove_unsupported' });
        modifiedFile = undefined;
    }
    const planned = await removal();
    expect(planned).toMatchObject({ ok: true, removalOffers: [{ status: 'eligible', selected: true }] });
    if (!planned.ok) throw new Error('Expected removal plan');
    mutations.length = 0;
    handlers.length = 0;
    const result = await applyMachineSetupEffectPlan({ plan: planned.removalPlans[0]!.plan, backend });
    expect(result.status).toBe('applied');
    expect(mutations).toEqual(scenario.removed);
    expect(handlers).toEqual(scenario.handler ? [scenario.handler] : []);

    removed.clear();
    present.clear();
    scenario.retained.forEach(id => present.add(id));
    for (const protectedOrigin of ['present', 'unknown'] as const) {
        origin = protectedOrigin;
        auditInstalled = scenario.id !== 'audit-logging';
        const protectedApply = await apply();
        const protectedFacts = observeMachineSetupInitialPresence(currentSources, [protectedApply]);
        expect(detach(protectedFacts)).toMatchObject({ ok: false, errorCode: 'remove_unsupported' });
        present.clear();
        scenario.retained.forEach(id => present.add(id));
    }
});
