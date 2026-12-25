import { afterEach, describe, expect, it } from 'vitest';
import { PromptInvocationsV1Schema } from '@happier-dev/protocol/prompts/library/promptInvocationsV1';

import { storage } from '../state/storage';
import { readAgentSessionCompactionAvailability } from '@/agents/backendCatalog/currentAgentCapabilities';

describe('suggestionCommands', () => {
    it('consumes the public availability answer for compact and preserves an advertised native command', async () => {
        storage.setState({ sessions: {} });
        const { getAllCommands, searchCommands } = await import('./suggestionCommands');
        for (const [metadata, status] of [
            [{ agentRuntimeCapabilitiesV1: { sessionCapabilities: { compaction: { events: true, manual: true } } } }, 'supported'],
            [{ agentRuntimeCapabilitiesV1: { sessionCapabilities: {} } }, 'unsupported'],
            [{}, 'unknown'],
        ] as const) {
            const compactionAvailability = readAgentSessionCompactionAvailability({ agentId: 'external/agent', metadata });
            expect(compactionAvailability.status).toBe(status);
            expect(getAllCommands(null, { compactionAvailability }).some(row => row.command === 'compact')).toBe(status === 'supported');
            expect((await searchCommands(null, 'compact', { compactionAvailability })).some(row => row.command === 'compact')).toBe(status === 'supported');
        }
        const compactionAvailability = readAgentSessionCompactionAvailability({ agentId: 'external/agent',
            metadata: { agentRuntimeCapabilitiesV1: { sessionCapabilities: {} } } });
        expect(await searchCommands(null, 'compact', { compactionAvailability,
            nativeCommands: [{ command: 'compact', description: 'Native command' }] })).toEqual([{ command: 'compact', description: 'Native command' }]);
    });
    it('offers Happier compact only for the opened runtime manual capability', async () => {
        storage.setState({ sessions: {} });
        const { getAllCommands, searchCommands } = await import('./suggestionCommands');
        for (const compaction of [undefined, null, { events: true } as const]) {
            expect(getAllCommands(null, { compaction }).some(row => row.command === 'compact')).toBe(false);
            expect((await searchCommands(null, 'compact', { compaction })).some(row => row.command === 'compact')).toBe(false);
        }
        const compaction = { events: true, manual: true } as const;
        expect(getAllCommands('s1', { compaction }).filter(row => row.command === 'compact')).toHaveLength(1);
        expect((await searchCommands('s1', 'compact', { compaction })).filter(row => row.command === 'compact')).toHaveLength(1);
        expect(getAllCommands(null).some(row => row.command === 'clear')).toBe(false);
    });

    it('preserves Agent compact commands and aliases without manual support and merges the default once', async () => {
        const { getAllCommands, searchCommands } = await import('./suggestionCommands');
        const nativeCommands = [
            { command: 'compact', description: 'Agent compaction' },
            { command: 'condense', description: 'Agent compaction alias' },
        ];
        for (const metadata of [
            { slashCommandDetails: nativeCommands },
            { slashCommands: nativeCommands.map(row => row.command) },
        ]) {
            // Storage boundary fixture supplies only the metadata this owner reads.
            storage.setState({ sessions: { s1: { metadata } } } as any);
            for (const compaction of [null, { events: true, manual: true } as const]) {
                const commands = getAllCommands('s1', { compaction });
                expect(commands.filter(row => row.command === 'compact')).toHaveLength(1);
                expect(commands.filter(row => row.command === 'condense')).toHaveLength(1);
            }
        }
        storage.setState({ sessions: {} });
        expect((await searchCommands(null, '', { nativeCommands, limit: 100 }))
            .filter(row => row.command === 'compact' || row.command === 'condense')).toEqual(nativeCommands);
    });

    it('uses the admitted Account catalog and never resurrects stale Settings tokens', async () => {
        storage.setState({ sessions: {}, settings: { promptInvocationsV1: { v: 1, entries: [{
            id: 'stale', token: '/stale', title: 'Stale', target: { kind: 'doc', artifactId: 'stale-doc' },
            behavior: 'insert', allowArgs: false, availableIn: 'global',
        }] } } } as any);
        const { getAllCommands } = await import('./suggestionCommands');
        const invocations = { v: 1 as const, entries: [{ id: 'current', token: '/current', title: 'Current',
            target: { kind: 'doc' as const, artifactId: 'current-doc' }, behavior: 'insert' as const,
            allowArgs: false, availableIn: 'global' as const }] };
        expect(getAllCommands(null, { invocations }).filter(row => row.promptInvocation).map(row => row.command)).toEqual(['current']);
        expect(getAllCommands(null, { invocations: { v: 1, entries: [] } }).some(row => row.command === 'stale')).toBe(false);
        expect(getAllCommands(null).some(row => row.command === 'stale')).toBe(false);
    });
    it('merges pre-session native commands with provider commands while preserving local built-in and template precedence', async () => {
        const invocations = PromptInvocationsV1Schema.parse({ v: 1, entries: [{
            id: 'local-template', token: '/template', title: 'Local template',
            target: { kind: 'doc', artifactId: 'local-doc' }, behavior: 'insert', allowArgs: false, availableIn: 'global',
        }] });
        storage.setState({ sessions: {} });
        const { searchCommands } = await import('./suggestionCommands');
        const nativeCommands = [
            { command: 'project-check', description: 'Check this project' },
            { command: 'init', description: 'Initialize this project' },
            { command: 'template', description: 'Provider template' },
            { command: '/Clear', description: 'Provider clear' },
            { command: 'clear', description: 'Duplicate provider clear' },
            { command: 'memory', description: 'Open project memory' },
        ];

        expect(await searchCommands(null, 'project-check', { nativeCommands, invocations }))
            .toEqual([{ command: 'project-check', description: 'Check this project' }]);
        const commands = await searchCommands(null, '', { nativeCommands, invocations, limit: 100 });
        expect(commands.filter((command) => command.command === 'clear')).toEqual([
            { command: 'clear', description: 'Provider clear' },
        ]);
        expect(commands.filter((command) => command.command === 'init')).toEqual([
            { command: 'init', description: 'Initialize this project' },
        ]);
        expect(commands.filter((command) => command.command === 'template')).toEqual([
            expect.objectContaining({ command: 'template', description: 'Local template', promptInvocation: expect.any(Object) }),
        ]);
        expect(commands.filter((command) => command.command === 'memory')).toEqual([
            { command: 'memory', description: 'Open project memory' },
        ]);
        storage.setState({ sessions: { live: { metadata: { slashCommandDetails: nativeCommands } } } } as any);
        const liveCommands = await searchCommands('live', '', { invocations, limit: 100 });
        expect(liveCommands.filter(command => /clear/i.test(command.command))).toEqual([
            { command: 'clear', description: 'Clear the conversation' },
        ]);
        expect(liveCommands.filter(command => command.command !== 'clear'))
            .toEqual(commands.filter(command => command.command !== 'clear'));

    });

    it('offers session-only prompts only when the addressed session exists', async () => {
        const invocations = PromptInvocationsV1Schema.parse({ v: 1, entries: [{ id: 'local', token: '/local', title: 'Local', target: { kind: 'doc', artifactId: 'doc' }, behavior: 'insert', allowArgs: false, availableIn: 'session_only' }] });
        const { getAllCommands } = await import('./suggestionCommands');
        const options = { invocations };
        expect(getAllCommands(null, options).some((c) => c.command === 'local')).toBe(false);
        expect(getAllCommands('missing', options).some((c) => c.command === 'local')).toBe(false);
        storage.setState({ sessions: { s1: { metadata: undefined } } } as any);
        expect(getAllCommands('s1', options).some((c) => c.command === 'local')).toBe(true);
    });
    afterEach(() => {
        // Keep tests isolated; reset to an empty-ish state.
        storage.setState({ sessions: {} } as any);
    });

    it('includes UI action-registry slash commands even when the session has no metadata', async () => {
        storage.setState({
            sessions: { s1: { metadata: undefined } },
            settings: { experiments: true, featureToggles: { 'execution.runs': true, 'pets.companion': true } },
        } as any);
        const { getAllCommands } = await import('./suggestionCommands');
        const commands = getAllCommands('s1');
        expect(commands.some((c) => c.command === 'review')).toBe(true);
        expect(commands.some((c) => c.command === 'h.review')).toBe(true);
        expect(commands.some((c) => c.command === 'pet')).toBe(true);
        expect(commands.some((c) => c.command === 'h.pet')).toBe(true);
        expect(commands.some((c) => c.command === 'clear')).toBe(true);
    });

    it('describes every Happier command in the reader\'s language', async () => {
        // Asserted in French: English copy would pass against a description that ignores the locale.
        const { preloadTranslationsForSettings, setPreferredLanguageFromSettings, t } = await import('@/text');
        await preloadTranslationsForSettings('fr');
        storage.setState({
            sessions: { s1: { metadata: undefined } },
            settings: { experiments: true, featureToggles: { 'execution.runs': true, 'pets.companion': true } },
        } as any);
        setPreferredLanguageFromSettings('fr');
        try {
            const { getAllCommands } = await import('./suggestionCommands');
            const describe = (command: string) => getAllCommands('s1', { compaction: { events: true, manual: true } })
                .find((row) => row.command === command)?.description;
            expect(describe('h.voice.reset')).toBe(t('commandPalette.commands.resetVoiceAgentTitle'));
            expect(describe('h.plan')).toBe(t('commandPalette.commands.startPlanRunTitle'));
            expect(describe('h.delegate')).toBe(t('actionPresentation.titles.subagents_delegate_start'));
            expect(describe('h.voice')).toBe(t('actionPresentation.titles.voice_agent_start'));
            expect(describe('h.runs')).toBe(t('actionPresentation.titles.execution_run_list'));
            expect(describe('compact')).toBe(t('agentInput.commands.compact'));
            expect(describe('clear')).toBe(t('agentInput.commands.clear'));
            expect(describe('h.voice.reset')).not.toBe('Reset voice agent');
        } finally {
            setPreferredLanguageFromSettings(null);
        }
    });

    it('omits execution-run slash commands when the execution runs feature is disabled', async () => {
        storage.setState({
            sessions: { s1: { metadata: undefined } },
            settings: { experiments: false, featureToggles: { 'execution.runs': false } },
        } as any);
        const { getAllCommands } = await import('./suggestionCommands');
        const commands = getAllCommands('s1');
        expect(commands.some((c) => c.command === 'review')).toBe(false);
        expect(commands.some((c) => c.command === 'h.review')).toBe(false);
        expect(commands.some((c) => c.command === 'h.plan')).toBe(false);
        expect(commands.some((c) => c.command === 'h.delegate')).toBe(false);
        expect(commands.some((c) => c.command === 'clear')).toBe(true);
    });

    it('omits disabled UI action-registry slash commands', async () => {
        storage.setState({
            sessions: { s1: { metadata: undefined } },
            settings: {
                experiments: true,
                featureToggles: { 'execution.runs': true },
                actionsSettingsV1: { v: 1, actions: { 'review.start': { disabledSurfaces: ['ui'] } } },
            },
        } as any);
        const { getAllCommands } = await import('./suggestionCommands');
        const commands = getAllCommands('s1');
        expect(commands.some((c) => c.command === 'review')).toBe(false);
        expect(commands.some((c) => c.command === 'h.review')).toBe(false);
        expect(commands.some((c) => c.command === 'clear')).toBe(true);
    });

    it('keeps goal available as a built-in slash command before session metadata loads', async () => {
        storage.setState({
            sessions: { s1: { metadata: undefined } },
            settings: { experiments: false, featureToggles: {} },
        } as any);
        const { searchCommands } = await import('./suggestionCommands');
        const commands = await searchCommands('s1', 'go');
        expect(commands.some((c) => c.command === 'goal')).toBe(true);
    });

    it('dedupes action-registry slash commands against session-provided commands', async () => {
        storage.setState({
            sessions: {
                s1: {
                    metadata: {
                        slashCommands: ['h.review'],
                    },
                },
            },
            settings: { experiments: true, featureToggles: { 'execution.runs': true } },
        } as any);

        const { getAllCommands } = await import('./suggestionCommands');
        const commands = getAllCommands('s1').filter((c) => c.command === 'h.review');
        expect(commands.length).toBe(1);
    });

    it('includes configured prompt template invocations', async () => {
        const invocations = PromptInvocationsV1Schema.parse({ v: 1, entries: [{
            id: 't1', token: '/foo', title: 'Foo template', target: { kind: 'doc', artifactId: 'a1' },
            behavior: 'insert', allowArgs: true, availableIn: 'global',
        }] });
        storage.setState({
            sessions: { s1: { metadata: undefined } },
            settings: {
                experiments: true,
                featureToggles: { 'execution.runs': true },
            },
        } as any);

        const { getAllCommands } = await import('./suggestionCommands');
        const commands = getAllCommands('s1', { invocations });
        expect(commands.find((c) => c.command === 'foo')).toMatchObject({
            command: 'foo',
            promptInvocation: {
                invocationId: 't1',
                token: '/foo',
                targetArtifactId: 'a1',
                behavior: 'insert',
                allowArgs: true,
            },
        });
    });

    it('includes built-in prompt commands when the session has no metadata', async () => {
        storage.setState({
            sessions: {},
            settings: { experiments: false, featureToggles: {} },
        } as any);

        const { getAllCommands } = await import('./suggestionCommands');
        const commands = getAllCommands('__new_session__');
        expect(commands.some((c) => c.command === 'happier-diagnose')).toBe(true);
    });

    it('dedupes prompt template tokens against existing action/default commands', async () => {
        const invocations = PromptInvocationsV1Schema.parse({ v: 1, entries: [{
            id: 't1', token: '/clear', title: 'Clear template', target: { kind: 'doc', artifactId: 'a1' },
            behavior: 'insert', allowArgs: false, availableIn: 'global',
        }, {
            id: 't2', token: '/h.review', title: 'Review template', target: { kind: 'doc', artifactId: 'a2' },
            behavior: 'insert', allowArgs: true, availableIn: 'global',
        }] });
        storage.setState({
            sessions: { s1: { metadata: undefined } },
            settings: {
                experiments: true,
                featureToggles: { 'execution.runs': true },
            },
        } as any);

        const { getAllCommands } = await import('./suggestionCommands');
        const commands = getAllCommands('s1', { invocations });
        expect(commands.filter((c) => c.command === 'clear').length).toBe(1);
        expect(commands.filter((c) => c.command === 'h.review').length).toBe(1);
    });

    it('keeps one deterministic qualified row per contributed Action when several raw aliases collide', async () => {
        const directReview = {
            identity: { pluginId: 'acme.alpha', localId: 'review' },
            qualifiedActionId: 'acme.alpha/review',
            title: 'Run Alpha review',
            description: 'Review the current workspace with Alpha.',
            icon: null,
            priority: 0,
            placement: 'primary' as const,
            scope: 'session' as const,
            scopes: ['session'] as const,
            slash: { tokens: ['/review', '/review-alias'] },
            inputHints: null,
            kind: 'direct' as const,
        };
        const formReview = {
            identity: { pluginId: 'acme.beta', localId: 'configure' },
            qualifiedActionId: 'acme.beta/configure',
            title: 'Configure Beta',
            description: 'Choose options for Beta.',
            icon: null,
            priority: 0,
            placement: 'secondary' as const,
            scope: 'session' as const,
            scopes: ['session'] as const,
            slash: { tokens: ['/review', '/review-alias'] },
            inputHints: {
                fields: [{ path: 'depth', title: 'Depth', widget: 'integer' as const }],
            },
            kind: 'form' as const,
        };
        const nativeCollision = {
            identity: { pluginId: 'acme.clear', localId: 'clear' },
            qualifiedActionId: 'acme.clear/clear',
            title: 'Clear through Acme',
            description: null,
            icon: null,
            priority: 0,
            placement: 'primary' as const,
            scope: 'session' as const,
            scopes: ['session'] as const,
            slash: { tokens: ['/clear'] },
            inputHints: null,
            kind: 'direct' as const,
        };
        const uniqueAction = {
            identity: { pluginId: 'acme.launch', localId: 'launch' },
            qualifiedActionId: 'acme.launch/launch',
            title: 'Launch Acme',
            description: null,
            icon: null,
            priority: 0,
            placement: 'primary' as const,
            scope: 'session' as const,
            scopes: ['session'] as const,
            slash: { tokens: ['/launch'] },
            inputHints: null,
            kind: 'direct' as const,
        };
        const mixedAliasesAction = {
            identity: { pluginId: 'acme.mixed', localId: 'run' },
            qualifiedActionId: 'acme.mixed/run',
            title: 'Run mixed aliases',
            description: null,
            icon: null,
            priority: 0,
            placement: 'primary' as const,
            scope: 'session' as const,
            scopes: ['session'] as const,
            // The unique alias sorts first. A row whose display name depends on
            // the first alias would wrongly expose `alpha-review` instead of
            // the stable qualified spelling once `/review` collides.
            slash: { tokens: ['/review', '/alpha-review'] },
            inputHints: null,
            kind: 'direct' as const,
        };
        const contributedActions = [
            directReview,
            formReview,
            nativeCollision,
            uniqueAction,
            mixedAliasesAction,
        ];

        storage.setState({
            sessions: { s1: { metadata: undefined } },
            settings: { experiments: false, featureToggles: {} },
        } as any);

        const { searchCommands } = await import('./suggestionCommands');
        // The picker receives controller-admitted Actions as one source beside
        // native commands and prompt invocations; they must not become a second
        // command registry or lose their exact Action identity during search.
        const options = { limit: 100, contributedActions };
        const commands = await searchCommands('s1', '', options);
        const actionRows = commands.filter((command) => command.pluginContributedAction);

        expect(actionRows.map((command) => ({
            command: command.command,
            key: command.key,
            searchTerms: command.searchTerms,
            action: command.pluginContributedAction,
        }))).toEqual([
            {
                command: 'acme.alpha/review',
                key: 'plugin-action:acme.alpha/review',
                searchTerms: ['review', 'review-alias', 'acme.alpha/review'],
                action: directReview,
            },
            {
                command: 'acme.beta/configure',
                key: 'plugin-action:acme.beta/configure',
                searchTerms: ['review', 'review-alias', 'acme.beta/configure'],
                action: formReview,
            },
            {
                command: 'acme.clear/clear',
                key: 'plugin-action:acme.clear/clear',
                searchTerms: ['clear', 'acme.clear/clear'],
                action: nativeCollision,
            },
            {
                command: 'launch',
                key: 'plugin-action:acme.launch/launch',
                searchTerms: ['launch', 'acme.launch/launch'],
                action: uniqueAction,
            },
            {
                command: 'acme.mixed/run',
                key: 'plugin-action:acme.mixed/run',
                searchTerms: ['alpha-review', 'review', 'acme.mixed/run'],
                action: mixedAliasesAction,
            },
        ]);
        // The contributor never wins a registration-order race against the
        // incumbent native handler.
        expect(commands.filter((command) => command.command === 'clear')).toHaveLength(1);

        // Qualification changes the displayed spelling, not the declared token
        // users type. This distinguishes the correct picker implementation from
        // one that preserves a collision row but makes it undiscoverable.
        const reviewMatches = await searchCommands('s1', 'review', options);
        expect(reviewMatches.filter((command) => command.pluginContributedAction).map(
            (command) => command.pluginContributedAction?.qualifiedActionId,
        )).toContain('acme.beta/configure');

        const aliasMatches = await searchCommands('s1', 'review-alias', options);
        expect(aliasMatches.filter((command) => command.pluginContributedAction).map(
            (command) => command.pluginContributedAction?.qualifiedActionId,
        )).toEqual(expect.arrayContaining([
            'acme.alpha/review',
            'acme.beta/configure',
        ]));

        const uniqueAliasMatches = await searchCommands('s1', 'alpha-review', options);
        expect(uniqueAliasMatches.filter((command) => command.pluginContributedAction).map(
            (command) => command.pluginContributedAction?.qualifiedActionId,
        )).toContain('acme.mixed/run');
    });
});
