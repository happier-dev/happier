import { describe, expect, it } from 'vitest';
import { MachineRecipeV1Schema } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import type { MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { readMachineSetupRecipeInputState } from './machineSetupRecipeInputsModel';

const ref = { pluginId: 'example.host', recipeId: 'journal', revision: '1' };
const recipe = { id: 'example.host/journal', pluginId: ref.pluginId, pluginVersion: '1', definition: MachineRecipeV1Schema.parse({
    id: ref.recipeId, revision: ref.revision, title: 'Journal', description: 'Keep logs within the chosen capacity.',
    inputSchema: { type: 'object', properties: { maximumUse: { type: 'string', minLength: 1 } }, required: ['maximumUse'], additionalProperties: false },
    inputHints: { fields: [{ path: 'maximumUse', title: 'Maximum disk use', widget: 'text', required: true }] }, steps: [],
}) };
const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, machineRecipesById: { [recipe.id]: recipe } };

describe('selected setup recipe input review', () => {
    it('reviews user fields without requesting a host-supplied credential or mutating the recipe declaration', () => {
        const suppliedRecipe = { ...recipe, definition: MachineRecipeV1Schema.parse({ ...recipe.definition,
            inputSchema: { type: 'object', properties: { maximumUse: { type: 'string', minLength: 1 }, senderPublicKey: { type: 'string', minLength: 1 } },
                required: ['maximumUse', 'senderPublicKey'], additionalProperties: false },
            inputHints: { fields: [{ path: 'maximumUse', title: 'Maximum disk use', widget: 'text', required: true },
                { path: 'senderPublicKey', title: 'Sender public key', widget: 'text', required: true }] },
        }) };
        const suppliedProjection = { ...projection, machineRecipesById: { [recipe.id]: suppliedRecipe } };
        const setup = { items: [{ kind: 'setupRecipe' as const, selection: { ref, inputs: { maximumUse: '2G' } } }] };
        const state = readMachineSetupRecipeInputState(setup, suppliedProjection, { suppliedInputKeys: ['senderPublicKey'] });
        expect(state.valid).toBe(true);
        expect(state.rows[0]?.fields.map(field => field.path)).toEqual(['maximumUse']);
        expect(readMachineSetupRecipeInputState({ items: [{ ...setup.items[0]!, selection: { ref, inputs: {} } }] },
            suppliedProjection, { suppliedInputKeys: ['senderPublicKey'] }).valid).toBe(false);
        expect(readMachineSetupRecipeInputState(setup, suppliedProjection).valid).toBe(false);
    });

    it('asks a nested input as its own fields: a required input requires each, a supplied one asks none', () => {
        const nestedRecipe = { ...recipe, definition: MachineRecipeV1Schema.parse({ ...recipe.definition,
            inputSchema: { type: 'object', properties: {
                endpoint: { type: 'object', properties: { host: { type: 'string', minLength: 1 }, port: { type: 'integer' } },
                    required: ['host', 'port'], additionalProperties: false },
                sender: { type: 'object', properties: { host: { type: 'string', minLength: 1 } }, required: ['host'], additionalProperties: false },
            }, required: ['sender'], additionalProperties: false },
            inputHints: { fields: [{ path: 'endpoint.host', title: 'Address', widget: 'text' }, { path: 'endpoint.port', title: 'Port', widget: 'integer' },
                { path: 'sender.host', title: 'Sender', widget: 'text', required: true }] },
        }) };
        const state = readMachineSetupRecipeInputState({ items: [{ kind: 'setupRecipe', selection: { ref, inputs: {} } }] },
            { ...projection, machineRecipesById: { [recipe.id]: nestedRecipe } },
            { suppliedInputKeys: ['sender'], requiredInputKeys: ['endpoint'] });
        expect(state.rows[0]?.fields.map(field => [field.path, field.required])).toEqual([['endpoint.host', true], ['endpoint.port', true]]);
        expect(state.rows[0]?.missing).toBe('Address');
    });

    it('uses the selected pinned recipe schema to require explicit input before planning, without seeding values', () => {
        const setup = { items: [{ kind: 'setupRecipe' as const, selection: { ref, inputs: {} } }] };
        const state = readMachineSetupRecipeInputState(setup, projection);
        expect(state.valid).toBe(false);
        expect(state.rows).toMatchObject([{ index: 0, input: {}, missing: 'Maximum disk use' }]);
        expect(readMachineSetupRecipeInputState({ items: [{ ...setup.items[0]!, selection: { ref, inputs: { maximumUse: '2G' } } }] }, projection).valid).toBe(true);
        expect(setup.items[0]?.selection.inputs).toEqual({});
    });

    it('does not render another revision or an unselected recipe, leaving unknown declaration admission to the native plan', () => {
        const setup = { items: [{ kind: 'setupRecipe' as const, selection: { ref: { ...ref, revision: '2' }, inputs: {} } }] };
        expect(readMachineSetupRecipeInputState(setup, projection).rows).toEqual([]);
        expect(readMachineSetupRecipeInputState({}, projection)).toMatchObject({ valid: true, rows: [] });
    });
});


it('reviews recipe inputs beside an Agent without treating the Agent as a recipe', () => {
    const selected = { kind: 'setupRecipe' as const, selection: { ref, inputs: { maximumUse: '2G' } } };
    const setup = { items: [{ kind: 'agent' as const, agentId: 'acme.coding/reviewer' }, selected] };
    expect(readMachineSetupRecipeInputState(setup, projection)).toMatchObject({ valid: true, rows: [{ index: 1 }] });
});

it('requires inputs for bundled secure-web-host recipes including nested object and list fields', () => {
    const sshRef = { pluginId: 'happier.machine.recipes', recipeId: 'ssh-hardening', revision: '1' } as const;
    const sshRecipe = { id: `${sshRef.pluginId}/${sshRef.recipeId}`, pluginId: sshRef.pluginId, pluginVersion: '1',
        definition: MachineRecipeV1Schema.parse({
            id: sshRef.recipeId, revision: sshRef.revision, title: 'SSH hardening',
            inputSchema: { type: 'object', properties: {
                administrator: { type: 'object', properties: {
                    username: { type: 'string', minLength: 1 }, host: { type: 'string', minLength: 1 }, address: { type: 'string', minLength: 1 },
                }, required: ['username', 'host', 'address'], additionalProperties: false },
                currentPort: { type: 'integer', minimum: 1, maximum: 65535 },
                sshServiceUnit: { type: 'string', enum: ['ssh.service', 'sshd.service'] },
            }, required: ['administrator', 'currentPort', 'sshServiceUnit'], additionalProperties: false },
            steps: [],
        }) };
    const sshProjection = { ...EMPTY_PLUGIN_UI_PROJECTION, machineRecipesById: { [sshRecipe.id]: sshRecipe } };
    const emptyState = readMachineSetupRecipeInputState({ items: [{ kind: 'setupRecipe', selection: { ref: sshRef, inputs: {} } }] }, sshProjection);
    expect(emptyState.valid).toBe(false);
    expect(emptyState.rows[0]?.fields.map(field => field.path)).toEqual([
        'administrator', 'currentPort', 'sshServiceUnit',
    ]);
    const filledState = readMachineSetupRecipeInputState({ items: [{ kind: 'setupRecipe', selection: { ref: sshRef, inputs: {
        administrator: { username: 'admin', host: 'server', address: '203.0.113.10' }, currentPort: 22, sshServiceUnit: 'ssh.service',
    } } }] }, sshProjection);
    expect(filledState.valid).toBe(true);
});

it('starts a review from each recipe’s declared defaults, keeping chosen values, so only real questions stay', async () => {
    const { seedMachineSetupRecipeInputDefaults } = await import('./machineSetupRecipeInputsModel');
    const withDefault = { ...recipe, definition: MachineRecipeV1Schema.parse({ ...recipe.definition,
        inputSchema: { type: 'object', properties: { maximumUse: { type: 'string', minLength: 1 }, owner: { type: 'string', minLength: 1 } },
            required: ['maximumUse', 'owner'], additionalProperties: false },
        inputHints: { fields: [{ path: 'maximumUse', title: 'Maximum disk use', widget: 'text', defaultValue: '1G' },
            { path: 'owner', title: 'Owner', widget: 'text', required: true }] },
    }) };
    const seededProjection = { ...projection, machineRecipesById: { [recipe.id]: withDefault } };
    const setup: MachineSetupV1 = { items: [
        { kind: 'setupRecipe', selection: { ref, inputs: {} } },
        { kind: 'setupRecipe', selection: { ref, inputs: { maximumUse: '4G' } } },
        { kind: 'setupRecipe', selection: { ref: { ...ref, revision: '2' }, inputs: {} } },
    ] };
    const seeded = seedMachineSetupRecipeInputDefaults(setup, seededProjection);
    expect(seeded.items?.map(item => item.kind === 'setupRecipe' ? item.selection.inputs : null))
        .toEqual([{ maximumUse: '1G' }, { maximumUse: '4G' }, {}]);
    // What is left to ask is the field with no default.
    expect(readMachineSetupRecipeInputState(seeded, seededProjection).rows.map(row => row.missing)).toEqual(['Owner', 'Owner']);
    expect(setup.items?.[0]).toMatchObject({ selection: { inputs: {} } });
});
