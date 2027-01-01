import * as z from 'zod/mini';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectedAccountManualForm } from './ConnectedAccountManualForm';

import { pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { hitAreaOverlap, readHitArea } from '@/dev/testkit/harness/hitFrameReach';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { PluginConfigurationSettingFieldV2Schema, PluginSettingFieldV2Schema } from '@happier-dev/protocol/plugins/contributions/settings';
import { HappierField } from '@happier-dev/plugin-ui/presentation';

// Opening a URL leaves the app (the platform's browser hand-off): the one boundary the console link reaches.
vi.mock('@/utils/url/requestOpenExternalUrl', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/url/requestOpenExternalUrl')>()), requestOpenExternalUrl: vi.fn() }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/text', () => ({ t: (key: string) => key }));

const fields = z.array(PluginSettingFieldV2Schema).parse([
    {
        id: 'identity',
        title: 'Email or username',
        schema: { type: 'string', minLength: 1 },
    },
    {
        id: 'token',
        title: 'API token',
        schema: { type: 'string', minLength: 1 },
        secret: true,
    },
]).map(field => ({ ...field, secret: Boolean(field.secret) }));

describe('ConnectedAccountManualForm', () => {
    it.each(['ios', 'android'] as const)('offers paste without a drop affordance for a secret document on %s', async platform => {
        const { Platform } = await import('react-native');
        const previous = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
        try {
            const jsonFields = z.array(PluginSettingFieldV2Schema).parse([
                { id: 'credentials', title: 'Service account JSON', schema: { type: 'string' }, secret: true,
                    presentation: { control: 'textarea', placeholder: 'Paste or drop JSON' } },
            ]).map(field => ({ ...field, secret: Boolean(field.secret) }));
            const screen = await renderScreen(<ConnectedAccountManualForm embedded title="Service account" submitting={false}
                fields={jsonFields} onSubmit={vi.fn()} />);
            expect(screen.findHostByTestId('connected-account-manual:credentials')!.props.placeholder)
                .toBe('connectedServicesSettings.secretDocumentPaste');
            await screen.unmount();
        } finally {
            Object.defineProperty(Platform, 'OS', { configurable: true, value: previous });
        }
    });

    it('uses the field’s declared placeholder on web', async () => {
        const screen = await renderScreen(<ConnectedAccountManualForm embedded title="Document" submitting={false}
            fields={[{ id: 'document', title: 'Signing document', schema: { type: 'string' }, secret: true,
                presentation: { control: 'textarea', placeholder: 'Paste the signing document' } }]} onSubmit={vi.fn()} />);
        expect(screen.getTextContent()).toContain('Paste the signing document');
        expect(screen.findHostByTestId('connected-account-manual:document')!.props.accessibilityHint).toBe('Paste the signing document');
        await screen.unmount();
    });

    it('collapses pasted service-account JSON to safe metadata and submits the original document', async () => {
        const onSubmit = vi.fn();
        const jsonFields = z.array(PluginSettingFieldV2Schema).parse([
            { id: 'credentials', title: 'Service account JSON', schema: { type: 'string', minLength: 1 }, secret: true,
                presentation: { control: 'textarea', placeholder: 'Paste or drop JSON' } },
        ]).map(field => ({ ...field, secret: Boolean(field.secret) }));
        const screen = await renderScreen(<ConnectedAccountManualForm embedded title="Service account" submitting={false}
            fields={jsonFields} onSubmit={onSubmit} />);
        const secret = JSON.stringify({ type: 'service_account', project_id: 'studio', private_key: 'PRIVATE KEY MUST STAY HIDDEN' });
        await act(async () => { screen.changeTextByTestId('connected-account-manual:credentials', secret); });
        const input = screen.findHostByTestId('connected-account-manual:credentials')!;
        expect(input.props.multiline).toBe(false);
        expect(input.props.value).toBe('studio');
        expect(screen.findHostByTestId('connected-account-manual:credentials.mask')!.props.children).toBe('· ••••');
        expect(input.props.editable).toBe(false);
        await screen.pressByTestIdAsync('connected-account-manual:submit');
        expect(onSubmit).toHaveBeenCalledWith({ fields: { credentials: secret } });
        await screen.pressByTestIdAsync('connected-account-manual:credentials.clear');
        expect(screen.findHostByTestId('connected-account-manual:credentials')!.props.value).toBe('');
    });

    it('keeps adjacent credential action targets from overlapping at the touch floor', async () => {
        vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
        try {
            const screen = await renderScreen(<ConnectedAccountManualForm embedded title="API key" submitting={false}
                fields={[fields[1]]} guided={{ consoleUrl: 'https://provider.example/keys', steps: ['Create a key'] }}
                onSubmit={vi.fn()} />);
            try {
                const reveal = () => screen.findHostByTestId('connected-account-manual:token.reveal')!;
                const clear = () => screen.findHostByTestId('connected-account-manual:token.clear')!;
                const loneReveal = readHitArea(reveal());
                await act(async () => { screen.changeTextByTestId('connected-account-manual:token', 'synthetic-key'); });
                const revealArea = readHitArea(reveal());
                const clearArea = readHitArea(clear());
                expect(hitAreaOverlap(revealArea, clearArea, { axis: 'horizontal' })).toBe(0);
                expect(revealArea.drawn).toEqual({ width: 18, height: 18 });
                expect(clearArea.drawn).toEqual(revealArea.drawn);
                expect(revealArea.height).toBe(44);
                expect(clearArea.height).toBe(44);
                expect(revealArea.insets.left).toBe(loneReveal.insets.left);
                expect(clearArea.insets.right).toBe(loneReveal.insets.right);
                expect(reveal().props).toMatchObject({ role: 'button', accessibilityLabel: 'connectedServicesSettings.keyReveal' });
                expect(clear().props).toMatchObject({ role: 'button', accessibilityLabel: 'connectedServicesSettings.keyClear' });
            } finally {
                await screen.unmount();
            }
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('offers clear only for a filled secret and removes it after clearing', async () => {
        const screen = await renderScreen(<ConnectedAccountManualForm embedded title="API key" submitting={false}
            fields={[fields[1]]} guided={{ consoleUrl: 'https://provider.example/keys', steps: ['Create a key'] }}
            onSubmit={vi.fn()} />);
        expect(screen.findHostByTestId('connected-account-manual:token.clear')).toBeNull();
        await act(async () => { screen.changeTextByTestId('connected-account-manual:token', 'secret'); });
        expect(screen.findHostByTestId('connected-account-manual:token.clear')).not.toBeNull();
        await screen.pressByTestIdAsync('connected-account-manual:token.clear');
        expect(screen.findHostByTestId('connected-account-manual:token')!.props.value).toBe('');
        expect(screen.findHostByTestId('connected-account-manual:token.clear')).toBeNull();
    });
    afterEach(async () => {
        const { clearActiveUnsavedChangesGuard } = await import('@/utils/navigation/runGuardedNavigation');
        clearActiveUnsavedChangesGuard();
    });

    it.each([false, true])('shows provider key guidance before a key matches a pattern (pattern declared: %s)', async hasPattern => {
        const hint = 'Use the provider account key shown in its dashboard.';
        const keyFields = z.array(PluginSettingFieldV2Schema).parse([
            { id: 'token', title: 'API key', schema: { type: 'string', minLength: 1,
                ...(hasPattern ? { pattern: '^box_' } : {}) }, secret: true },
        ]).map(field => ({ ...field, secret: Boolean(field.secret) }));
        const screen = await renderScreen(<ConnectedAccountManualForm embedded title="API key" submitting={false}
            fields={keyFields} guided={{ consoleUrl: 'https://provider.example/keys', steps: ['Create a key'], shapeHint: hint }}
            onSubmit={vi.fn()} />);
        const visibleHint = () => screen.tree.findAll(node => node.props.children === hint);
        expect(visibleHint().length).toBeGreaterThan(0);
        await act(async () => {
            screen.tree.find(node => node.type === ('TextInput' as never)
                && node.props.testID === 'connected-account-manual:token').props.onChangeText('wrong-kind');
        });
        expect(visibleHint().length).toBeGreaterThan(0);
    });

    it('asks for no name where the guide sets up a server and there is no key to name', async () => {
        const screen = await renderScreen(<ConnectedAccountManualForm title="Your server"
            fields={[]} guided={{ consoleUrl: 'https://provider.example/guide', steps: ['Set up your server.'],
                copyValue: { label: 'Run this', value: 'serve --unchanged' } }}
            submitting={false} onSubmit={vi.fn()} />);
        expect(screen.findHostByTestId('connected-account-manual:step:0')).not.toBeNull();
        expect(screen.findHostByTestId('connected-account-manual:copy-value')).not.toBeNull();
        expect(screen.findHostByTestId('connected-account-manual:name')).toBeNull();
    });

    it('submits an optional account label separately from the descriptor secret fields in guided key setup', async () => {
        const onSubmit = vi.fn();
        const screen = await renderScreen(<ConnectedAccountManualForm embedded title="API key" submitting={false}
            fields={[fields[1]]} guided={{ consoleUrl: 'https://provider.example/keys', steps: ['Create a key'], billingNote: 'Billed by the service' }}
            onSubmit={onSubmit} />);
        await act(async () => {
            screen.tree.find((node) => node.type === ('TextInput' as never) && node.props.testID === 'connected-account-manual:token').props.onChangeText('secret-key');
            screen.tree.find((node) => node.type === ('TextInput' as never) && node.props.testID === 'connected-account-manual:name').props.onChangeText('Build server');
        });
        await screen.pressByTestIdAsync('connected-account-manual:submit');
        expect(onSubmit).toHaveBeenCalledWith({ fields: { token: 'secret-key' }, displayName: 'Build server' });
    });

    it('submits every descriptor field as a string without retaining prior secret values', async () => {
        const onSubmit = vi.fn(async () => {});
        const tree = (await renderScreen(
            <ConnectedAccountManualForm
                title="Manual authentication"
                fields={fields}
                submitting={false}
                onSubmit={onSubmit}
            />,
        )).tree;

        const identity = tree.find((node) => node.type === ('TextInput' as never) && node.props.testID === 'connected-account-manual:identity');
        const token = tree.find((node) => node.type === ('TextInput' as never) && node.props.testID === 'connected-account-manual:token');

        expect(identity.props.value).toBe('');
        expect(token.props.value).toBe('');
        expect(token.props.secureTextEntry).toBe(true);

        await act(async () => {
            identity.props.onChangeText('alice@example.test');
            token.props.onChangeText('secret-token');
        });
        await pressTestInstanceAsync(
            tree.find((node) => node.props.testID === 'connected-account-manual:submit'),
        );

        expect(onSubmit).toHaveBeenCalledWith({
            fields: {
                identity: 'alice@example.test',
                token: 'secret-token',
            },
        });
    });

    it('keeps the primary disabled until every required descriptor field has a value', async () => {
        const onSubmit = vi.fn();
        const screen = await renderScreen(
            <ConnectedAccountManualForm title="Manual authentication" fields={fields} submitting={false} onSubmit={onSubmit} />,
        );
        const submit = () => screen.tree.find((node) => node.props.testID === 'connected-account-manual:submit');
        expect(submit().props.disabled).toBe(true);
        await act(async () => {
            screen.tree.find((node) => node.type === ('TextInput' as never) && node.props.testID === 'connected-account-manual:identity').props.onChangeText('ada');
        });
        expect(submit().props.disabled).toBe(true);
        await act(async () => {
            screen.tree.find((node) => node.type === ('TextInput' as never) && node.props.testID === 'connected-account-manual:token').props.onChangeText('secret');
        });
        expect(submit().props.disabled).toBe(false);
    });

    it('says on the field why a filled value does not match its declared shape, and does not submit', async () => {
        const onSubmit = vi.fn();
        const shaped = z.array(PluginSettingFieldV2Schema).parse([
            { id: 'token', title: 'API token', schema: { type: 'string', pattern: '^tok_' }, secret: true },
        ]).map(field => ({ ...field, secret: Boolean(field.secret) }));
        const screen = await renderScreen(
            <ConnectedAccountManualForm title="Manual authentication" fields={shaped} submitting={false} onSubmit={onSubmit} />,
        );
        await act(async () => {
            screen.tree.find((node) => node.type === ('TextInput' as never) && node.props.testID === 'connected-account-manual:token').props.onChangeText('nope');
        });
        await screen.pressByTestIdAsync('connected-account-manual:submit');

        expect(onSubmit).not.toHaveBeenCalled();
        // The field says what is wrong, once; the section does not add a second, vaguer "Error".
        expect(screen.tree.findByType(ItemGroup).props.description).toBeUndefined();
        const token = screen.tree.find(
            (node) => node.type === ('TextInput' as never) && node.props.testID === 'connected-account-manual:token',
        );
        expect(token.props.accessibilityLabel).toBe('API token: connectedServicesSettings.manualFieldInvalid');
        expect(screen.tree.findAll(
            (node) => node.props.testID === 'connected-account-manual:token.error'
                && node.props.accessibilityRole === 'alert',
        )).not.toHaveLength(0);
    });

    it('leads a guided key with the declared steps and one console link, not a link per field', async () => {
        const screen = await renderScreen(<ConnectedAccountManualForm embedded title="API key" submitting={false}
            fields={fields} guided={{ consoleUrl: 'https://provider.example/keys', steps: ['Open API tokens.', 'Create a token with Read & Write.', 'Copy it.'], billingNote: 'Billed by the service' }}
            onSubmit={vi.fn()} />);
        const stepIds = [...new Set(screen.tree.findAll((node) => typeof node.props.testID === 'string'
            && node.props.testID.startsWith('connected-account-manual:step:')).map((node) => node.props.testID as string))];
        expect(stepIds).toEqual(['connected-account-manual:step:0', 'connected-account-manual:step:1', 'connected-account-manual:step:2']);
        expect(screen.tree.findAll((node) => node.props.testID === 'connected-account-manual:open-console').length).toBeGreaterThan(0);
        // The link closes the steps; no field row carries its own "create one" line or link.
        expect(screen.tree.findAll((node) => node.type === Item && node.props.subtitleAccessory)).toHaveLength(0);
    });

    // Providers ORCH ruling 6 (lab credentials crConnect expired): in the Connect sheet the key's source is one link beside
    // its field's label, opening the declared console; the numbered steps stay on the page form.
    it('offers a guided key\'s console as one link beside the key field\'s label in the Connect sheet, with no steps', async () => {
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const { requestOpenExternalUrl } = await import('@/utils/url/requestOpenExternalUrl');
        const screen = await renderScreen(<ListPresentationProvider value="page" pageInsets="contained">
            <ConnectedAccountManualForm embedded title="Access token" submitting={false} fields={[fields[1]]}
                guided={{ consoleUrl: 'https://vercel.example/tokens', service: 'Vercel', steps: ['Create an access token in [Vercel account settings].', 'Choose the team.', 'Copy the token.'] }}
                onSubmit={vi.fn()} />
        </ListPresentationProvider>);
        expect(screen.tree.findAll((node) => typeof node.props.testID === 'string'
            && node.props.testID.startsWith('connected-account-manual:step:'))).toHaveLength(0);
        const tokenField = screen.tree.find((node) => node.type === HappierField && node.props.label === 'API token');
        expect(tokenField.props.labelAction).toBeTruthy();
        await pressTestInstanceAsync(screen.tree.find((node) => node.props.testID === 'connected-account-manual:open-console'
            && typeof node.props.onPress === 'function'));
        expect(requestOpenExternalUrl).toHaveBeenCalledWith('https://vercel.example/tokens');
    });

    it('lists per-feature permissions in the guide', async () => {
        const screen = await renderScreen(<ConnectedAccountManualForm embedded title="API token" submitting={false} fields={[fields[1]]}
            guided={{ consoleUrl: 'https://provider.example/keys', steps: ['Create a token.'], permissions: [{ feature: 'Workers', items: ['Scripts: Edit', 'CI: Edit'] }, { feature: 'Pages', items: ['Pages: Edit'] }] }}
            onSubmit={vi.fn()} />);
        expect(screen.findHostByTestId('connected-account-manual:permission:0')).toBeTruthy();
        expect(screen.findHostByTestId('connected-account-manual:permission:1')).toBeTruthy();
    });

    it('folds Advanced fields until opened and still submits what they hold', async () => {
        const onSubmit = vi.fn();
        const withAdvanced = z.array(PluginSettingFieldV2Schema).parse([
            { id: 'token', title: 'API token', schema: { type: 'string', minLength: 1 }, secret: true },
            { id: 'clientId', title: 'Client ID', schema: { type: 'string' }, presentation: { advanced: true } },
        ]).map(field => ({ ...field, secret: Boolean(field.secret) }));
        const screen = await renderScreen(<ConnectedAccountManualForm embedded title="API token" submitting={false} fields={withAdvanced} onSubmit={onSubmit} />);
        const input = (id: string) => screen.tree.findAll((node) => node.type === ('TextInput' as never) && node.props.testID === `connected-account-manual:${id}`);
        const disclosure = screen.tree.findAll((node) => node.props.testID === 'connected-account-advanced');
        expect(disclosure.length).toBeGreaterThan(0);
        expect(disclosure[0]!.props.expanded).toBe(false);
        await act(async () => { disclosure[0]!.props.onExpandedChange(true); });
        await act(async () => {
            input('token')[0]!.props.onChangeText('secret');
            input('clientId')[0]!.props.onChangeText('own-client');
        });
        await screen.pressByTestIdAsync('connected-account-manual:submit');
        expect(onSubmit).toHaveBeenCalledWith({ fields: { token: 'secret', clientId: 'own-client' } });
    });

    it('asks for the secret first, then the settings it needs, then the optional name', async () => {
        const configurationFields = z.array(PluginConfigurationSettingFieldV2Schema).parse([
            { id: 'accountId', title: 'Account ID', schema: { type: 'string', minLength: 1 }, required: true },
        ]);
        const screen = await renderScreen(<ConnectedAccountManualForm embedded title="API token" submitting={false} fields={[fields[1]]}
            guided={{ consoleUrl: 'https://provider.example/keys', steps: ['Open API tokens'] }}
            configuration={{ fields: configurationFields, values: {}, configuredSecretFieldIds: [] }}
            onSubmit={vi.fn()} />);
        const inputs = screen.tree.findAll((node) => node.type === ('TextInput' as never)).map((node) => node.props.testID as string);
        const at = (id: string) => inputs.indexOf(id);
        expect(at('connected-account-manual:token')).toBeGreaterThanOrEqual(0);
        expect(at('connected-account-manual:token')).toBeLessThan(at('connected-account-configuration:accountId'));
        expect(at('connected-account-configuration:accountId')).toBeLessThan(at('connected-account-manual:name'));
    });

    it.each([
        ['the Connect sheet', 'contained', 'stacked'],
        ['a page', 'standard', 'adaptive'],
    ] as const)('in %s (%s insets), lays the key and name rows out %s', async (_where, pageInsets, layout) => {
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const screen = await renderScreen(<ListPresentationProvider value="page" pageInsets={pageInsets}>
            <ConnectedAccountManualForm embedded title="API token" submitting={false} fields={[fields[1]]}
                guided={{ consoleUrl: 'https://provider.example/keys', steps: ['Open API tokens'] }} onSubmit={vi.fn()} />
        </ListPresentationProvider>);
        const rowLayout = (title: string) => screen.tree.findAllByType(Item).find((row) => row.props.title === title)?.props.accessoryLayout;
        if (pageInsets === 'contained') {
            // UISYS-CONNECT-POLISH: flow sheets use the shared stacked field anatomy, without configuration rows.
            const { HappierField } = await import('@happier-dev/plugin-ui/presentation');
            const labels = screen.tree.findAllByType(HappierField).map(field => field.props.label);
            expect(labels).toContain('API token');
            expect(labels).toContain('connectedServicesSettings.keyName');
        } else {
            expect(rowLayout('API token')).toBe(layout);
            expect(rowLayout('connectedServicesSettings.keyName')).toBe(layout);
        }
    });

    it('registers a dirty manual secret draft with the shared shell-navigation guard', async () => {
        const tree = (await renderScreen(
            <ConnectedAccountManualForm
                title="Manual authentication"
                fields={fields}
                submitting={false}
                onSubmit={vi.fn()}
            />,
        )).tree;

        await act(async () => {
            tree.find(
                (node) => node.type === ('TextInput' as never) && node.props.testID === 'connected-account-manual:token',
            ).props.onChangeText('secret-token');
        });

        const { getActiveUnsavedChangesGuard } = await import('@/utils/navigation/runGuardedNavigation');
        expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current).toBe(true);
    });

    it('clears a secret draft when the same mounted attempt receives a changed manual descriptor', async () => {
        const screen = await renderScreen(
            <ConnectedAccountManualForm
                title="Manual authentication"
                fields={fields}
                submitting={false}
                onSubmit={vi.fn()}
            />,
        );

        await act(async () => {
            screen.tree.find(
                (node) => node.type === ('TextInput' as never) && node.props.testID === 'connected-account-manual:token',
            ).props.onChangeText('secret-token');
        });
        const refreshedFields = fields.map((field) => (
            field.id === 'token' ? { ...field, title: 'Replacement token' } : field
        ));
        await act(async () => {
            screen.tree.update(
                <ConnectedAccountManualForm
                    title="Manual authentication"
                    fields={refreshedFields}
                    submitting={false}
                    onSubmit={vi.fn()}
                />,
            );
        });

        expect(screen.tree.find(
            (node) => node.type === ('TextInput' as never) && node.props.testID === 'connected-account-manual:token',
        ).props.value).toBe('');
        const { getActiveUnsavedChangesGuard } = await import('@/utils/navigation/runGuardedNavigation');
        expect(getActiveUnsavedChangesGuard()?.isDirtyRef.current ?? false).toBe(false);
    });
    it('submits a choice with only one option without asking for it', async () => {
        const sourceFields = z.array(PluginSettingFieldV2Schema).parse([
            { id: 'source', title: 'Source', default: 'native', schema: { type: 'string', enum: ['native'] },
                presentation: { control: 'select', options: [{ value: 'native', title: 'Muse login' }] } },
        ]).map(field => ({ ...field, secret: Boolean(field.secret) }));
        const onSubmit = vi.fn();
        const screen = await renderScreen(<ConnectedAccountManualForm embedded title="Import" submitting={false}
            fields={sourceFields} lead="Copies the login already on the chosen machine." onCancel={vi.fn()} onSubmit={onSubmit} />);
        expect(screen.tree.findAll(node => node.props.testID === 'connected-account-manual:source')).toHaveLength(0);
        expect(screen.tree.findAll(node => node.props.children === 'Copies the login already on the chosen machine.').length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync('connected-account-manual:submit');
        expect(onSubmit).toHaveBeenCalledWith({ fields: { source: 'native' } });
    });

    it('offers Saved key only when the Account owns a saved secret', async () => {
        const { applySavedSecretCatalogPage, resetSavedSecretCatalogSnapshotsForTests } = await import('@/sync/store/settings/savedSecretCatalogSnapshot');
        resetSavedSecretCatalogSnapshotsForTests();
        const scope = { serverId: 'home-a', accountId: 'account-a' } as const;
        const accountLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const keyFields = [fields[1]];
        const empty = await renderScreen(<ConnectedAccountManualForm embedded title="API key" submitting={false}
            fields={keyFields} accountLifetime={accountLifetime} onSubmit={vi.fn()} />);
        expect(empty.tree.findAll(node => node.props.testID === 'connected-account-manual:mode:saved')).toHaveLength(0);
        expect(empty.tree.findAll(node => node.props.testID === 'connected-account-manual:token:choose')).toHaveLength(0);
        await act(async () => empty.tree.unmount());

        const received: Parameters<typeof applySavedSecretCatalogPage>[0]['entries'][number] = {
            ref: 'happier:shared-secret:v1:resource-a', source: 'shared_resource', relationship: 'recipient', name: 'Team API key',
            kind: 'apiKey', encryptionMode: null, owner: null, accessSources: [], audience: null, ownerAccountId: 'owner-a', revision: 1,
            materialStatus: 'ready', capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false },
        };
        await act(async () => applySavedSecretCatalogPage({ scope, observedAt: 1, entries: [received] }));
        const screen = await renderScreen(<ConnectedAccountManualForm embedded title="API key" submitting={false}
            fields={keyFields} accountLifetime={accountLifetime} onSubmit={vi.fn()} />);
        const has = (testID: string) => screen.tree.findAll(node => node.props.testID === testID).length > 0;
        expect(has('connected-account-manual:token')).toBe(true);
        expect(has('connected-account-manual:token:choose')).toBe(false);
        expect(has('connected-account-manual:mode:saved')).toBe(false);
        await act(async () => applySavedSecretCatalogPage({ scope, observedAt: 2, entries: [received, {
            ...received, ref: 'happier:shared-secret:v1:owned-key', name: 'My API key', relationship: 'owner', ownerAccountId: scope.accountId,
        }] }));
        await screen.pressByTestIdAsync('connected-account-manual:mode:saved');
        expect(has('connected-account-manual:token:choose')).toBe(true);
        expect(screen.tree.findAll(node => node.type === ('TextInput' as never) && node.props.testID === 'connected-account-manual:token')).toHaveLength(0);
    });
});
