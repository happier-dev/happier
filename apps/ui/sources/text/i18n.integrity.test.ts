import { describe, expect, it } from 'vitest';
import { getThemeSurfaceReference } from '@happier-dev/plugin-sdk/ui';
import { ACTION_ID_FAMILIES_V1, type ActionIdFamilyV1 } from '@happier-dev/protocol/actions/actionIds';
import { BrowserAutomationActionKindV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { resolvePluginUiFrameworkTranslations } from '@/components/plugins/surfaces/pluginUiFrameworkTranslations';
import { actionIdFamilyTitleKey } from '@/components/settings/actions/actionSettingsFamily';

import { en } from './translations/en';
import { ru } from './translations/ru';
import { pl } from './translations/pl';
import { es } from './translations/es';
import { fr } from './translations/fr';
import { it as itLocale } from './translations/it';
import { pt } from './translations/pt';
import { ca } from './translations/ca';
import { de } from './translations/de';
import { zhHans } from './translations/zh-Hans';
import { zhHant } from './translations/zh-Hant';
import { ja } from './translations/ja';

import { SUPPORTED_LANGUAGE_CODES, type SupportedLanguage } from './_all';
import { BUNDLED_PLUGIN_TRANSLATIONS as englishBundle } from './bundledPluginTranslations/en.generated';
import { loadLocaleBundle } from './localeBundleLoaders';
import { registriesTranslations } from './translations/registriesTranslations';

import { auditTranslations, findEnglishWords, findMissingKeys, flattenTranslationLeaves } from '../../tools/i18n/translationAudit';

async function loadPluginBundles(): Promise<ReadonlyMap<SupportedLanguage, Readonly<Record<string, string | undefined>>>> {
    return new Map(await Promise.all(SUPPORTED_LANGUAGE_CODES.map(async locale => [
        locale, locale === 'en' ? englishBundle : (await loadLocaleBundle(locale)).plugins,
    ] as const)));
}

const EXTERNAL_SESSION_FUNCTION_TRANSLATIONS: Readonly<Record<string, readonly unknown[]>> = {
    'externalSessions.operationImportCountUnknown': [{ imported: 12 }],
    'externalSessions.operationImportCountEstimated': [{ imported: 12, total: 20 }],
    'externalSessions.operationPublishedThrough': [{ sequence: 12 }],
    'externalSessions.externalAgentStatusOnMachine': [{
        agent: 'AGENT_MARKER',
        machine: 'MACHINE_MARKER',
        status: 'STATUS_MARKER',
    }],
    'externalSessions.sharingTranscriptOnMachine': [{ machine: 'MACHINE_MARKER' }],
    'externalSessions.sharingSharedUpTo': [{ time: 'TIME_MARKER' }],
    'externalSessions.sharingSnapshotFrom': [{ time: 'TIME_MARKER' }],
    'externalSessions.settingsIntegrationRemediationOpenSettings': [{ path: 'PATH_MARKER' }],
    'externalSessions.settingsIntegrationRemediationSelectAccount': [{ service: 'SERVICE_MARKER' }],
    'externalSessions.settingsIntegrationRemediationInstallDependency': [{ dependency: 'DEPENDENCY_MARKER' }],
    'externalSessions.settingsIntegrationRemediationOpenUrl': [{ url: 'URL_MARKER' }],
    'externalSessions.settingsIntegrationReviewTitle': [{ agent: 'AGENT_MARKER' }],
    'externalSessions.settingsIntegrationReviewBody': [{ entries: 'ENTRIES_MARKER' }],
    'externalSessions.settingsIntegrationUninstallTitle': [{ agent: 'AGENT_MARKER' }],
    'externalSessions.settingsAgentAutoLinkTitle': [{ agent: 'AGENT_MARKER' }],
    'externalSessions.settingsAgentBrowseTitle': [{ agent: 'AGENT_MARKER' }],
    'externalSessions.browseSearchIncomplete': [{ count: 12 }],
    'externalSessions.browseSourceCodexConnectedServices': [{ service: 'SERVICE_MARKER' }],
};

const EXTERNAL_SESSION_NEIGHBORING_STRING_KEYS = [
    'chatFooter.checkingExternalSessionTakeover',
    'chatFooter.externalSessionTakeoverAvailable',
    'chatFooter.externalSessionMachineOffline',
    'chatFooter.externalSessionStatusUnavailable',
    'chatFooter.externalSessionProcessRunning',
    'chatFooter.externalSessionRecheck',
    'chatFooter.externalSessionTakeoverBlocked',
    'chatFooter.switchingToPersistedTakeover',
    'chatFooter.switchingToDirectTakeover',
    'chatFooter.takeOverDirect',
    'chatFooter.directTakeoverDialogTitle',
    'chatFooter.directTakeoverDialogBody',
    'chatFooter.directTakeoverDialogDirectTitle',
    'chatFooter.directTakeoverDialogDirectBody',
    'chatFooter.directTakeoverDialogPersistTitle',
    'chatFooter.directTakeoverDialogPersistBody',
    'status.workingExternally',
    'status.needsInputExternally',
    'status.retryingExternally',
    'status.ready',
    'status.recentlyActive',
    'status.externalStatusUnknown',
    'sessionsList.storageExternalFilter',
] as const;

const EXTERNAL_SESSION_SAME_VALUE_BY_LOCALE: Readonly<Record<string, ReadonlySet<string>>> = {
    // These standard UI terms have the same spelling in the listed locales.
    'externalSessions.browseAgents': new Set(['ca']),
    'externalSessions.settingsPrivacyGroupTitle': new Set(['it']),
    'externalSessions.settingsMachineOnline': new Set(['it', 'pt']),
    'externalSessions.settingsMachineOffline': new Set(['it', 'pt', 'pl']),
    // A product name: every locale keeps it untranslated.
    'externalSessions.browseSourceCursorCli': new Set(['ru', 'pl', 'es', 'fr', 'it', 'pt', 'ca', 'de', 'zh-Hans', 'zh-Hant', 'ja']),
};

function readTranslationLeaf(root: unknown, key: string): unknown {
    return key.split('.').reduce<unknown>((node, part) => {
        return node && typeof node === 'object'
            ? (node as Record<string, unknown>)[part]
            : undefined;
    }, root);
}

function callSampledTranslation(value: unknown, args: readonly unknown[]): string | null {
    if (typeof value !== 'function') return null;
    const result = value(...args);
    return typeof result === 'string' ? result : null;
}

describe('i18n integrity', () => {
    it('resolves every surface registry label in all public locale roots', () => {
        for (const surface of getThemeSurfaceReference()) {
            for (const [code, root] of Object.entries({ en, ca, de, es, fr, it: itLocale, ja, pl, pt, ru, zhHans, zhHant })) {
                const label = readTranslationLeaf(root, surface.labelKey);
                expect(typeof label, `${code}: ${surface.id}`).toBe('string');
                expect(label, `${code}: ${surface.id}`).not.toBe('');
            }
        }
    });
    it('localizes each Home picture refusal in every supported locale', () => {
        for (const [locale, root] of Object.entries({ ca, de, es, fr, it: itLocale, ja, pl, pt, ru, zhHans, zhHant })) {
            for (const key of ['homePictureInvalid', 'homePictureUploadUnavailable', 'homePictureEncryptionMismatch'] as const) {
                const message = root.attachments.alerts[key];
                expect(message, `${locale}: ${key}`).toMatch(/\S/);
                expect(message, `${locale}: ${key}`).not.toBe(en.attachments.alerts[key]);
            }
        }
        expect(zhHant.attachments.alerts.homePictureEncryptionMismatch).not.toBe(zhHans.attachments.alerts.homePictureEncryptionMismatch);
    });
    it('resolves every canonical Action family title at each public locale root', () => {
        for (const family of Object.keys(ACTION_ID_FAMILIES_V1) as ActionIdFamilyV1[]) {
            const key = actionIdFamilyTitleKey(family);
            for (const [code, root] of Object.entries({ en, ca, de, es, fr, it: itLocale, ja, pl, pt, ru, zhHans, zhHant })) {
                const label = readTranslationLeaf(root, key);
                expect(typeof label, `${code}: ${key}`).toBe('string');
                expect(label, `${code}: ${key}`).not.toBe('');
            }
        }
    });
    it('resolves the Status column title of the Sessions library in every locale root', () => {
        for (const [code, root] of Object.entries({ en, ca, de, es, fr, it: itLocale, ja, pl, pt, ru, zhHans, zhHant })) {
            const label = readTranslationLeaf(root, 'common.status');
            expect(typeof label, code).toBe('string');
            expect(label, code).not.toBe('');
        }
    });
    it('resolves theme registry copy and its Apply action in every supported locale', () => {
        for (const [code, root] of Object.entries({ en, ca, de, es, fr, it: itLocale, ja, pl, pt, ru, zhHans, zhHant })) {
            expect(readTranslationLeaf(root, 'common.apply'), code).toBeTypeOf('string');
        }
        for (const [code, registry] of Object.entries(registriesTranslations)) {
            for (const count of [1, 2, 5]) {
                const label = registry.itemCount({ kind: 'theme', count });
                expect(label, code).not.toContain('undefined');
                expect(label, code).toMatch(/\S/);
                expect(registry.add.found({ kind: 'theme', count }), code).not.toContain('undefined');
            }
            expect(registry.view.purpose({ kind: 'theme' }), code).not.toContain('undefined');
        }
    });
    it('localizes the share-only River and Galaxy geometry captions in every supported locale', () => {
        const english = en.usage.board.charts;
        for (const [code, root] of Object.entries({ ca, de, es, fr, it: itLocale, ja, pl, pt, ru, zhHans, zhHant })) {
            for (const key of ['riverShareCaption', 'galaxyCaption'] as const) {
                const caption = root.usage.board.charts[key];
                expect.soft(caption, `${code}: ${key}`).toBeTypeOf('string');
                expect.soft(caption, `${code}: ${key}`).not.toBe(english[key]);
            }
        }
    });
    it('provides the desktop window Action family label in every supported locale', () => {
        const english = readTranslationLeaf(en, 'actionFamilies.desktop_windows');
        expect(typeof english).toBe('string');
        for (const [code, root] of Object.entries({ ca, de, es, fr, it: itLocale, ja, pl, pt, ru, zhHans, zhHant })) {
            const label = readTranslationLeaf(root, 'actionFamilies.desktop_windows');
            expect(typeof label, code).toBe('string');
            expect(label, code).not.toBe(english);
        }
    });
    it('does not expose locale-only leaves through shared spreads or composition', () => {
        const englishKeys = new Set(flattenTranslationLeaves(en).map(({ key }) => key));
        const locales = [
            { code: 'ru', root: ru }, { code: 'pl', root: pl }, { code: 'es', root: es },
            { code: 'fr', root: fr }, { code: 'it', root: itLocale }, { code: 'pt', root: pt },
            { code: 'ca', root: ca }, { code: 'de', root: de }, { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant }, { code: 'ja', root: ja },
        ];
        // Structural assignment permits extra fields on shared references; only the
        // composed locale sees those fields and Traditional Chinese's merged overrides.
        for (const { code, root } of locales) {
            const extraKeys = flattenTranslationLeaves(root).map(({ key }) => key)
                // An approval sentence is its own English text and key; actionTitles.test.ts checks these tables.
                .filter((key) => !englishKeys.has(key) && !key.startsWith('actionPresentation.approvalSummaries.'));
            expect(extraKeys, code).toEqual([]);
        }
    });

    it('keeps machine resource Actions, suggestions and widget copy reachable at the public locale roots', () => {
        for (const locale of [en, ca, de, es, fr, itLocale, ja, pl, pt, ru, zhHans, zhHant]) {
            expect(locale.settingsActions.families.resources.reading.title.length).toBeGreaterThan(0);
            expect(locale.settingsActions.facts.automations.subtitle.length).toBeGreaterThan(0);
            expect(locale.machineResources.askSuggestions.prompts.memory({ machine: 'Atlas' })).toContain('Atlas');
            expect(locale.machineResources.askSuggestions.reasons.disk({ amount: '10 GB' })).toContain('10 GB');
            expect(locale.machines.widgets.machine_vitals.length).toBeGreaterThan(0);
            expect(locale.machines.widgets.inputs.volume.length).toBeGreaterThan(0);
            expect(locale.widgetAdd.prompts.machine.length).toBeGreaterThan(0);
        }
    });

    it('names a sentence or a function nobody translated, and accepts names and words the language shares', () => {
        const translations = {
            sentence: 'Close this terminal',
            counted: ({ count }: { count: number }) => count === 1 ? '1 waiting message' : `${count} waiting messages`,
            commits: ({ count }: { count: number }) => `${count} commits`,
            product: 'Tailscale Funnel',
            value: ({ value }: { value: string }) => `· ${value}`,
            address: 'https://example.com/webhook',
        };
        const reports = auditTranslations({
            en: translations,
            locales: ['fr', 'ru'].map((code) => ({ code, root: translations })),
        });

        expect(reports.fr.untranslatedStrings.map(({ key }) => key)).toEqual(['sentence', 'counted']);
        expect(reports.ru.untranslatedStrings.map(({ key }) => key)).toEqual(['sentence', 'counted', 'commits']);
    });

    // The browser and local-services corridors (RU2 surfaces finalization, R-9). U-8 shipped the
    // whole `browserContext.editor` sub-block in English only: it existed in `en` and in `de`, and
    // in none of the other ten locales, so the annotation editor rendered untranslated for most of
    // the world. No namespace assertion covered these surfaces, which is why nothing caught it.
    // Shape parity is asserted rather than key presence alone so that a leaf which changes from a
    // string to a formatter in `en` — a real source of runtime `t(...)` breakage — also fails here.
    it('keeps the browser and local-services namespaces complete in every supported locale', () => {
        const missingActionLabels = BrowserAutomationActionKindV1Schema.options.filter((kind) => {
            const label = readTranslationLeaf(en, `browserShell.devtools.automation.action.${kind}`);
            return typeof label !== 'string' || label.trim().length === 0;
        });
        expect(missingActionLabels).toEqual([]);

        const locales = [
            { code: 'ru', root: ru },
            { code: 'pl', root: pl },
            { code: 'es', root: es },
            { code: 'fr', root: fr },
            { code: 'it', root: itLocale },
            { code: 'pt', root: pt },
            { code: 'ca', root: ca },
            { code: 'de', root: de },
            { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant },
            { code: 'ja', root: ja },
        ];
        // Every top-level namespace reached by `t(...)` from `components/browser/**`,
        // `components/sessions/localServices/**` and computer use (`computerUse`).
        const corridorNamespaces = [
            'browserContext',
            'browserDiagnostics',
            'browserLaunchpad',
            'browserPresence',
            'computerUse',
            'browserTool',
            'browserRecording',
            'browserShell',
            'browserSurface',
            'localServices',
        ] as const;

        const shapeMismatches = corridorNamespaces.flatMap((namespace) => {
            const expected = flattenTranslationLeaves(en[namespace])
                .map((leaf) => `${leaf.key}:${leaf.kind}`)
                .sort();
            return locales.flatMap(({ code, root }) => {
                const actual = flattenTranslationLeaves(root[namespace])
                    .map((leaf) => `${leaf.key}:${leaf.kind}`)
                    .sort();
                const missing = expected.filter((leaf) => !actual.includes(leaf));
                return missing.length === 0
                    ? []
                    : [`${code}: ${namespace} missing ${missing.join(', ')}`];
            });
        });

        expect(shapeMismatches).toEqual([]);
    });

    it('keeps the Voice namespace complete in every supported locale', () => {
        const locales = [
            { code: 'ru', root: ru },
            { code: 'pl', root: pl },
            { code: 'es', root: es },
            { code: 'fr', root: fr },
            { code: 'it', root: itLocale },
            { code: 'pt', root: pt },
            { code: 'ca', root: ca },
            { code: 'de', root: de },
            { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant },
            { code: 'ja', root: ja },
        ];
        // The whole Voice namespace, not just its settings screen. This assertion used to
        // read only `settingsVoice.*` while claiming Voice was complete, so 216 absent
        // leaves on the LIVE surface — `voiceAssistant` status and every Dictation error,
        // `voiceSurface.reconnect`, `voiceActivity` badges — stayed invisible to it and
        // rendered in English during a spoken conversation in ten of eleven locales.
        const voiceNamespaces = ['settingsVoice', 'voiceAssistant', 'voiceSurface', 'voiceActivity', 'devVoiceQa'];
        const missing = locales.flatMap((locale) => findMissingKeys(en, locale))
            .filter(({ key }) => voiceNamespaces.some((ns) => key === ns || key.startsWith(`${ns}.`)));

        // Voice used to carry a separately tracked backlog of 2,060 English-only leaves.
        // It is closed: every Voice leaf now exists in all eleven locales, and a missing
        // key here would silently render that Voice surface in English again.
        expect(missing).toEqual([]);
    });

    it('ships the job Workflow example and job input copy in every locale', () => {
        for (const [locale, root] of Object.entries({ en, ru, pl, es, fr, it: itLocale, pt, ca, de, zhHans, zhHant, ja })) {
            for (const key of [
                'workflows.examples.workThroughAJob.title',
                'workflows.examples.workThroughAJob.description',
                'workflows.examples.jobTask.title',
                'workflows.examples.jobTask.description',
            ]) {
                expect(readTranslationLeaf(root, key), `${locale}.${key}`).toEqual(expect.stringMatching(/\S/));
            }
        }
    });

    it('keeps plural Automation trigger and exact-turn copy localized with stable identities', () => {
        const locales = [
            { code: 'ru', root: ru }, { code: 'pl', root: pl }, { code: 'es', root: es },
            { code: 'fr', root: fr }, { code: 'it', root: itLocale }, { code: 'pt', root: pt },
            { code: 'ca', root: ca }, { code: 'de', root: de }, { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant }, { code: 'ja', root: ja },
        ];
        const requiredPrefixes = [
            'automations.pluralEditor.',
            'automations.exactTurn.',
        ];
        const missing = locales.flatMap((locale) => findMissingKeys(en, locale))
            .filter(({ key }) => requiredPrefixes.some((prefix) => key.startsWith(prefix)));
        expect(missing).toEqual([]);

        // The recipe composer's execution-target controls live at the canonical
        // automations namespace; these exact leaves must be native in every
        // locale (the composer renders them on every authoring surface).
        const requiredExactKeys = [
            'automations.form.trigger.target',
            'automations.form.trigger.targetNewSession',
            'automations.form.trigger.targetExistingSession',
            'automations.form.trigger.targetExecutionRun',
            'automations.form.trigger.chooseExistingSession',
            'automations.form.trigger.executionNoTools',
            'automations.form.trigger.executionReadOnly',
        ];
        const missingExact = locales.flatMap((locale) => findMissingKeys(en, locale))
            .filter(({ key }) => requiredExactKeys.includes(key));
        expect(missingExact).toEqual([]);

        const interpolationCases = [
            { key: 'automations.pluralEditor.turnCompletedSource', args: [{ session: 'SESSION_MARKER', ordinal: 17 }], markers: ['SESSION_MARKER', '17'] },
            { key: 'automations.list.sessionLifecycleParentTurn', args: [{ sessionId: 'SESSION_ID_MARKER' }], markers: ['SESSION_ID_MARKER'] },
            { key: 'automations.detail.trigger.identity', args: [{ id: 'TRIGGER_ID_MARKER', revision: 23 }], markers: ['TRIGGER_ID_MARKER', '23'] },
            { key: 'automations.detail.runMeta.triggerIdentity', args: [{ id: 'TRIGGER_ID_MARKER', revision: 29 }], markers: ['TRIGGER_ID_MARKER', '29'] },
        ] as const;
        const droppedMarkers = locales.flatMap(({ code, root }) => interpolationCases.flatMap(({ key, args, markers }) => {
            const rendered = callSampledTranslation(readTranslationLeaf(root, key), args);
            return rendered && markers.every((marker) => rendered.includes(marker))
                ? []
                : [`${code}: ${key} dropped ${markers.join(', ')}`];
        }));
        expect(droppedMarkers).toEqual([]);
    });

    it('keeps the Voice diagnostic-recording consent complete in every supported locale', () => {
        const locales = [
            { code: 'ru', root: ru },
            { code: 'pl', root: pl },
            { code: 'es', root: es },
            { code: 'fr', root: fr },
            { code: 'it', root: itLocale },
            { code: 'pt', root: pt },
            { code: 'ca', root: ca },
            { code: 'de', root: de },
            { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant },
            { code: 'ja', root: ja },
        ];
        const requiredKeys = new Set([
            'settingsVoice.diagnostics.consentTitle',
            'settingsVoice.diagnostics.consentBody',
            'settingsVoice.diagnostics.consentAction',
        ]);
        const missing = locales.flatMap((locale) => findMissingKeys(en, locale))
            .filter(({ key }) => requiredKeys.has(key));

        expect(missing).toEqual([]);
    });

    // A settings-action alert is composed from a headline plus optional fact
    // lines, so a single missing leaf renders one alert in two languages.
    it('keeps voice provider settings-action failure copy complete in every supported locale', () => {
        const keys = [
            'operationFailed',
            'operationFailedUnsaved',
            'operationFailedVoiceNotFound',
            'operationFailedStage',
            'operationFailedStatus',
        ] as const;
        const sampleArgs = [{ stage: 'validate_voice', status: 500 }];
        const locales = [
            { code: 'ru', root: ru },
            { code: 'pl', root: pl },
            { code: 'es', root: es },
            { code: 'fr', root: fr },
            { code: 'it', root: itLocale },
            { code: 'pt', root: pt },
            { code: 'ca', root: ca },
            { code: 'de', root: de },
            { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant },
            { code: 'ja', root: ja },
        ];

        const failures = locales.flatMap(({ code, root }) => keys.flatMap((key) => {
            const englishValue = readTranslationLeaf(en, `settingsVoice.realtimeProviders.${key}`);
            const value = readTranslationLeaf(root, `settingsVoice.realtimeProviders.${key}`);
            const english = typeof englishValue === 'function'
                ? callSampledTranslation(englishValue, sampleArgs)
                : englishValue;
            const localized = typeof englishValue === 'function'
                ? callSampledTranslation(value, sampleArgs)
                : value;
            if (typeof localized !== 'string' || localized.trim().length === 0) {
                return [`${code}: ${key} is missing`];
            }
            return localized === english ? [`${code}: ${key} falls back to English`] : [];
        }));

        expect(failures).toEqual([]);
    });

    it('keeps the Codex Live account and privacy namespace complete in every supported locale', () => {
        const expected = flattenTranslationLeaves(en.settingsVoice.realtimeProviders.codex)
            .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
            .sort((left, right) => left.key.localeCompare(right.key));
        const locales = [
            { code: 'ru', root: ru },
            { code: 'pl', root: pl },
            { code: 'es', root: es },
            { code: 'fr', root: fr },
            { code: 'it', root: itLocale },
            { code: 'pt', root: pt },
            { code: 'ca', root: ca },
            { code: 'de', root: de },
            { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant },
            { code: 'ja', root: ja },
        ];

        const mismatches = locales.flatMap(({ code, root }) => {
            const actual = flattenTranslationLeaves(root.settingsVoice?.realtimeProviders?.codex)
                .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
                .sort((left, right) => left.key.localeCompare(right.key));
            return JSON.stringify(actual) === JSON.stringify(expected)
                ? []
                : [`${code}: ${actual.length}/${expected.length} Codex Live translation leaves`];
        });
        const untranslated = Object.values(auditTranslations({ en, locales }))
            .flatMap((report) => report.untranslatedStrings)
            .filter((entry) => entry.key.startsWith('settingsVoice.realtimeProviders.codex.'));

        expect(mismatches).toEqual([]);
        expect(untranslated).toEqual([]);
    });

    it('keeps selectable provider privacy and local-resumption semantics localized', () => {
        const locales = [
            { code: 'en', root: en, idToken: 'ID', negativeToken: 'does not' },
            { code: 'ru', root: ru, idToken: 'идентификатор', negativeToken: 'не' },
            { code: 'pl', root: pl, idToken: 'identyfikator', negativeToken: 'nie' },
            { code: 'es', root: es, idToken: 'identificador', negativeToken: 'no' },
            { code: 'fr', root: fr, idToken: 'identifiant', negativeToken: 'non' },
            { code: 'it', root: itLocale, idToken: 'identificatore', negativeToken: 'non' },
            { code: 'pt', root: pt, idToken: 'identificador', negativeToken: 'não' },
            { code: 'ca', root: ca, idToken: 'identificador', negativeToken: 'no' },
            { code: 'de', root: de, idToken: 'ID', negativeToken: 'nicht' },
            { code: 'zh-Hans', root: zhHans, idToken: '标识符', negativeToken: '不会' },
            { code: 'zh-Hant', root: zhHant, idToken: '識別碼', negativeToken: '不會' },
            { code: 'ja', root: ja, idToken: 'ID', negativeToken: '削除しません' },
        ];
        const englishResumption = en.settingsVoice?.realtimeProviders?.resumption;
        const englishResumptionField = en.settingsVoice?.realtimeProviders?.fields?.resumption;
        const englishOptInCopy = [
            englishResumptionField?.title,
            englishResumptionField?.subtitle,
            englishResumption?.confirmTitle,
            englishResumption?.confirmBody,
            englishResumption?.confirmAction,
        ];

        const failures = locales.flatMap(({ code, root, idToken, negativeToken }) => {
            const realtimeProviders = root.settingsVoice?.realtimeProviders;
            // Only host-owned conversation providers belong here. Google's speech
            // disclosures moved to the Google plugin contribution when they were split
            // into role-specific STT and TTS copy, and the plugin bundle — not the host
            // tree — is their single owner. They are asserted in the plugin-owned test
            // below; naming them here would demand a second host copy of the same fact.
            const disclosures = [
                realtimeProviders?.openai?.privacyDisclosure,
                realtimeProviders?.xai?.privacyDisclosure,
                realtimeProviders?.codex?.privacyDisclosure,
            ];
            const resumption = realtimeProviders?.resumption;
            const resumptionField = realtimeProviders?.fields?.resumption;
            const forgetCopy = [
                resumption?.forgetTitle,
                resumption?.forgetSubtitle,
                resumption?.forgotten,
                resumption?.unsupported,
                resumption?.failed,
            ];
            const optInCopy = [
                resumptionField?.title,
                resumptionField?.subtitle,
                resumption?.confirmTitle,
                resumption?.confirmBody,
                resumption?.confirmAction,
            ];
            const combinedForgetCopy = forgetCopy.filter((value) => typeof value === 'string').join(' ');
            const combinedOptInCopy = optInCopy.filter((value) => typeof value === 'string').join(' ');
            const subtitle = typeof resumption?.forgetSubtitle === 'string' ? resumption.forgetSubtitle : '';
            const confirmBody = typeof resumption?.confirmBody === 'string' ? resumption.confirmBody : '';
            return [
                ...(disclosures.every((value) => typeof value === 'string' && value.trim().length > 0)
                    ? [] : [`${code}: missing provider disclosure`]),
                ...(forgetCopy.every((value) => typeof value === 'string' && value.trim().length > 0)
                    ? [] : [`${code}: incomplete forget copy`]),
                ...(optInCopy.every((value) => typeof value === 'string' && value.trim().length > 0)
                    ? [] : [`${code}: incomplete resumption opt-in copy`]),
                ...(code === 'en' || optInCopy.every((value, index) => value !== englishOptInCopy[index])
                    ? [] : [`${code}: resumption opt-in copy falls back to English`]),
                ...(combinedForgetCopy.includes('Happier') && combinedForgetCopy.includes(idToken)
                    ? [] : [`${code}: forget copy does not identify Happier's saved id`]),
                ...(combinedOptInCopy.includes('Happier') && combinedOptInCopy.includes('xAI') && combinedOptInCopy.includes(idToken)
                    ? [] : [`${code}: resumption opt-in copy does not identify Happier's saved xAI id`]),
                ...(confirmBody.includes('{minutes}')
                    ? [] : [`${code}: resumption confirmation lost its retention placeholder`]),
                ...(subtitle.includes('xAI') && subtitle.toLocaleLowerCase().includes(negativeToken.toLocaleLowerCase())
                    ? [] : [`${code}: forget subtitle does not disclaim xAI deletion`]),
            ];
        });

        expect(failures).toEqual([]);
    });

    /**
     * Provider processing disclosures for plugin-contributed Voice providers are owned by the
     * plugin contribution, not by a host locale file. `resolveRawTranslationValue` consults the
     * host tree (active locale, then English) before the plugin bundle, so a host copy of one of
     * these keys would shadow every plugin translation and pin the disclosure to English. The
     * assertions below therefore read the shipped bundle a user actually resolves and also refuse
     * a competing host copy.
     *
     * Role accuracy is the point of the split: an STT-only selection sends microphone audio and
     * no reply text, a TTS-only selection sends reply text and no microphone audio. One combined
     * "audio and text" string told the user the wrong thing in both directions, and the shape that
     * made it possible was a single provider-level key shared by both roles. Requiring the two
     * values to differ in every locale is what a re-merged disclosure cannot satisfy.
     */
    it('keeps plugin-owned voice processing disclosures complete and role-distinct in every locale', async () => {
        const pluginBundles = await loadPluginBundles();
        const rolePairs = [
            {
                stt: 'settingsVoice.realtimeProviders.google.sttPrivacyDisclosure',
                tts: 'settingsVoice.realtimeProviders.google.ttsPrivacyDisclosure',
            },
            {
                stt: 'settingsVoice.realtimeProviders.speechProcessing.openAiCompatStt',
                tts: 'settingsVoice.realtimeProviders.speechProcessing.openAiCompatTts',
            },
        ];

        const failures = rolePairs.flatMap(({ stt, tts }) => [
            ...([stt, tts].flatMap((key) => (
                readTranslationLeaf(en, key) === undefined
                    ? []
                    : [`host tree keeps a competing copy of ${key}`]
            ))),
            ...SUPPORTED_LANGUAGE_CODES.flatMap((code) => {
                const bundle = pluginBundles.get(code);
                const sttValue = bundle?.[stt];
                const ttsValue = bundle?.[tts];
                if (typeof sttValue !== 'string' || sttValue.trim().length === 0) {
                    return [`${code}: ${stt} is missing from the shipped plugin bundle`];
                }
                if (typeof ttsValue !== 'string' || ttsValue.trim().length === 0) {
                    return [`${code}: ${tts} is missing from the shipped plugin bundle`];
                }
                return sttValue === ttsValue
                    ? [`${code}: ${stt} and ${tts} share one combined disclosure`]
                    : [];
            }),
        ]);

        expect(failures).toEqual([]);

        // English is the one locale whose wording can be asserted directly, and it is where a
        // re-merge would show first: transcription copy must not promise speech synthesis, and
        // speech copy must not promise that microphone audio is transmitted.
        const googleStt = englishBundle['settingsVoice.realtimeProviders.google.sttPrivacyDisclosure'] ?? '';
        const googleTts = englishBundle['settingsVoice.realtimeProviders.google.ttsPrivacyDisclosure'] ?? '';
        expect(googleStt).toMatch(/transcription/iu);
        expect(googleStt).not.toMatch(/text-to-speech/iu);
        expect(googleTts).toMatch(/text-to-speech/iu);
        expect(googleTts).not.toMatch(/audio/iu);

        const compatStt = englishBundle['settingsVoice.realtimeProviders.speechProcessing.openAiCompatStt'] ?? '';
        const compatTts = englishBundle['settingsVoice.realtimeProviders.speechProcessing.openAiCompatTts'] ?? '';
        expect(compatStt).toMatch(/audio for transcription/iu);
        expect(compatStt).not.toMatch(/speech synthesis/iu);
        expect(compatTts).toMatch(/speech synthesis/iu);
        expect(compatTts).not.toMatch(/audio for transcription/iu);
    });

    it('keeps every shipped plugin bundle complete across supported locales', async () => {
        const pluginBundles = await loadPluginBundles();
        const missing = SUPPORTED_LANGUAGE_CODES.flatMap((code) => {
            const bundle = pluginBundles.get(code);
            return Object.keys(englishBundle).flatMap((key) => {
                const value = bundle?.[key];
                return typeof value === 'string' && value.trim().length > 0
                    ? []
                    : [`${code}: ${key}`];
            });
        });

        expect(missing).toEqual([]);
    });

    it('actually localizes shipped plugin Agent subtitles instead of repeating English', async () => {
        const pluginBundles = await loadPluginBundles();
        // FX, Droid and Kimi each shipped one English `messages` object mapped over
        // every locale. That passes a completeness check while showing English to
        // every non-English user, so completeness alone cannot be the only gate.
        //
        // Agent display names are product names and legitimately repeat, so this
        // asserts the one key family that always carries translatable prose: the
        // experimental subtitle. A bundle that is genuinely localized produces more
        // than one distinct value across the supported locales.
        const subtitleKeys = Object.keys(englishBundle)
            .filter((key) => /^profiles\.aiBackend\..*SubtitleExperimental$/u.test(key));

        expect(subtitleKeys.length).toBeGreaterThan(0);

        const untranslated = subtitleKeys.flatMap((key) => {
            const values = new Set(SUPPORTED_LANGUAGE_CODES.map((code) => (
                pluginBundles.get(code)?.[key]
            )));
            return values.size > 1 ? [] : [key];
        });

        expect(untranslated).toEqual([]);
    });

    it('keeps the provider settings namespace complete in every supported locale', () => {
        const expected = flattenTranslationLeaves(en.settingsProviders)
            .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
            .sort((left, right) => left.key.localeCompare(right.key));
        const locales = [
            { code: 'ru', root: ru },
            { code: 'pl', root: pl },
            { code: 'es', root: es },
            { code: 'fr', root: fr },
            { code: 'it', root: itLocale },
            { code: 'pt', root: pt },
            { code: 'ca', root: ca },
            { code: 'de', root: de },
            { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant },
            { code: 'ja', root: ja },
        ];

        const mismatches = locales.flatMap(({ code, root }) => {
            const actual = flattenTranslationLeaves(root.settingsProviders)
                .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
                .sort((left, right) => left.key.localeCompare(right.key));
            return JSON.stringify(actual) === JSON.stringify(expected)
                ? []
                : [`${code}: ${actual.length}/${expected.length} provider translation leaves`];
        });

        expect(mismatches).toEqual([]);
    });

    it('keeps the provider session namespace complete in every supported locale', () => {
        const expected = flattenTranslationLeaves(en.session.providerBinding)
            .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
            .sort((left, right) => left.key.localeCompare(right.key));
        const locales = [
            { code: 'ru', root: ru },
            { code: 'pl', root: pl },
            { code: 'es', root: es },
            { code: 'fr', root: fr },
            { code: 'it', root: itLocale },
            { code: 'pt', root: pt },
            { code: 'ca', root: ca },
            { code: 'de', root: de },
            { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant },
            { code: 'ja', root: ja },
        ];

        const mismatches = locales.flatMap(({ code, root }) => {
            const actual = flattenTranslationLeaves(root.session.providerBinding)
                .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
                .sort((left, right) => left.key.localeCompare(right.key));
            return JSON.stringify(actual) === JSON.stringify(expected)
                ? []
                : [`${code}: ${actual.length}/${expected.length} provider session translation leaves`];
        });

        expect(mismatches).toEqual([]);
    });

    // Saved Secrets are the one catalog a person reaches from Profiles, MCP, Voice, providers and
    // Team sharing, so a locale gap here renders English in the middle of an otherwise localized
    // credential flow — and worse, in the destructive share disclosure that explains who will be
    // able to read the secret. `secrets` lives in the per-locale files rather than a typed shared
    // module, so nothing but this assertion can notice a leaf that exists only in `en`. Shape
    // parity, not key presence: a leaf that becomes a formatter in `en` breaks `t(...)` at runtime
    // in every locale that still carries a plain string.
    it('keeps a distinct consequence description for every offered permission mode in every supported locale', () => {
        const locales = [
            { code: 'en', root: en }, { code: 'ru', root: ru }, { code: 'pl', root: pl }, { code: 'es', root: es },
            { code: 'fr', root: fr }, { code: 'it', root: itLocale }, { code: 'pt', root: pt },
            { code: 'ca', root: ca }, { code: 'de', root: de }, { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant }, { code: 'ja', root: ja },
        ];
        // Only Default depends on the Agent; the other choices promise the same for every one, from one set.
        const offered = [
            ...(['permissionMode', 'codexPermissionMode', 'geminiPermissionMode'] as const).map((prefix) => ({ prefix, segment: 'default' })),
            ...['readOnly', 'safeYolo', 'yolo'].map((segment) => ({ prefix: 'permissionMode' as const, segment })),
        ];
        const problems = locales.flatMap(({ code, root }) => offered.flatMap(({ prefix, segment }) => {
            const group = root.agentInput[prefix] as Record<string, unknown>;
            const label = group[segment];
            const description = group[`${segment}Description`];
            if (typeof description !== 'string' || description.length === 0) return [`${code}: ${prefix}.${segment}Description missing`];
            if (description === label) return [`${code}: ${prefix}.${segment}Description repeats its label`];
            if (code !== 'en' && description === (en.agentInput[prefix] as Record<string, unknown>)[`${segment}Description`]) {
                return [`${code}: ${prefix}.${segment}Description is untranslated`];
            }
            return [];
        }));
        expect(problems).toEqual([]);
    });

    it('says why an Agent install or update failed in every supported locale', () => {
        const locales = [
            { code: 'ru', root: ru }, { code: 'pl', root: pl }, { code: 'es', root: es },
            { code: 'fr', root: fr }, { code: 'it', root: itLocale }, { code: 'pt', root: pt },
            { code: 'ca', root: ca }, { code: 'de', root: de }, { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant }, { code: 'ja', root: ja },
        ];
        const text = (value: unknown) => typeof value === 'function' ? String(value({ time: '12:30', agent: 'Codex' })) : String(value);
        const untranslated = locales.flatMap(({ code, root }) => Object.entries(en.agentInstallJob)
            .filter(([key, value]) => text((root.agentInstallJob as Record<string, unknown>)[key]) === text(value))
            .map(([key]) => `${code}: ${key}`));
        expect(untranslated).toEqual([]);
    });

    it('keeps the Saved Secret namespace complete in every supported locale', () => {
        const locales = [
            { code: 'ru', root: ru }, { code: 'pl', root: pl }, { code: 'es', root: es },
            { code: 'fr', root: fr }, { code: 'it', root: itLocale }, { code: 'pt', root: pt },
            { code: 'ca', root: ca }, { code: 'de', root: de }, { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant }, { code: 'ja', root: ja },
        ];
        const expected = flattenTranslationLeaves(en.secrets).map((leaf) => `${leaf.key}:${leaf.kind}`).sort();
        const shapeMismatches = locales.flatMap(({ code, root }) => {
            const actual = new Set(flattenTranslationLeaves(root.secrets).map((leaf) => `${leaf.key}:${leaf.kind}`));
            const missing = expected.filter((leaf) => !actual.has(leaf));
            return missing.length === 0 ? [] : [`${code}: secrets missing ${missing.join(', ')}`];
        });

        expect(shapeMismatches).toEqual([]);

        const untranslated = Object.values(auditTranslations({ en, locales }))
            .flatMap((report) => report.untranslatedStrings)
            .filter((entry) => entry.key.startsWith('secrets.catalog.'));
        expect(untranslated).toEqual([]);
    });

    it('keeps Find copy complete without English fallback values', () => {
        const locales = [
            { code: 'ru', root: ru }, { code: 'pl', root: pl }, { code: 'es', root: es },
            { code: 'fr', root: fr }, { code: 'it', root: itLocale }, { code: 'pt', root: pt },
            { code: 'ca', root: ca }, { code: 'de', root: de }, { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant }, { code: 'ja', root: ja },
        ];
        const untranslated = Object.values(auditTranslations({ en, locales }))
            .flatMap((report) => report.untranslatedStrings)
            .filter((entry) => entry.key.startsWith('find.') || entry.key === 'settingsAppearance.themeProfiles.groups.find')
            .map((entry) => `${entry.locale}: ${entry.key} = ${JSON.stringify(entry.value)}`);
        expect(untranslated).toEqual([]);
    });

    it('keeps Session access translations complete without unintended English fallback', () => {
        const locales = [
            { code: 'ru', root: ru }, { code: 'pl', root: pl }, { code: 'es', root: es },
            { code: 'fr', root: fr }, { code: 'it', root: itLocale }, { code: 'pt', root: pt },
            { code: 'ca', root: ca }, { code: 'de', root: de }, { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant }, { code: 'ja', root: ja },
        ];
        const expected = flattenTranslationLeaves(en.session.access).map(({ key, kind }) => ({ key, kind }));
        for (const { root } of locales) {
            expect(flattenTranslationLeaves(root.session.access).map(({ key, kind }) => ({ key, kind }))).toEqual(expected);
        }
        expect(Object.values(auditTranslations({ en, locales }))
            .flatMap((report) => report.untranslatedStrings)
            .filter((entry) => entry.key.startsWith('session.access.'))).toEqual([]);
    });

    it('keeps plugin-management translations complete without English fallback copy', () => {
        const locales = [
            { code: 'ru', root: ru },
            { code: 'pl', root: pl },
            { code: 'es', root: es },
            { code: 'fr', root: fr },
            { code: 'it', root: itLocale },
            { code: 'pt', root: pt },
            { code: 'ca', root: ca },
            { code: 'de', root: de },
            { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant },
            { code: 'ja', root: ja },
        ];
        const expected = flattenTranslationLeaves(en.settingsPlugins)
            .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
            .sort((left, right) => left.key.localeCompare(right.key));
        const mismatches = locales.flatMap(({ code, root }) => {
            const actual = flattenTranslationLeaves(root.settingsPlugins)
                .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
                .sort((left, right) => left.key.localeCompare(right.key));
            return JSON.stringify(actual) === JSON.stringify(expected)
                ? []
                : [`${code}: ${actual.length}/${expected.length} plugin-management translation leaves`];
        });
        const untranslated = Object.values(auditTranslations({ en, locales }))
            .flatMap((report) => report.untranslatedStrings)
            .filter((entry) => entry.key.startsWith('settingsPlugins.'));

        expect(mismatches).toEqual([]);
        expect(untranslated).toEqual([]);
    });

    it('keeps host-rendered plugin-surface translations complete without English fallback copy', () => {
        const locales = [
            { code: 'ru', root: ru },
            { code: 'pl', root: pl },
            { code: 'es', root: es },
            { code: 'fr', root: fr },
            { code: 'it', root: itLocale },
            { code: 'pt', root: pt },
            { code: 'ca', root: ca },
            { code: 'de', root: de },
            { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant },
            { code: 'ja', root: ja },
        ];
        const expected = flattenTranslationLeaves({ pluginSurfaces: en.pluginSurfaces, pluginRuntime: en.pluginRuntime })
            .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
            .sort((left, right) => left.key.localeCompare(right.key));
        const mismatches = locales.flatMap(({ code, root }) => {
            const actual = flattenTranslationLeaves({ pluginSurfaces: root.pluginSurfaces, pluginRuntime: root.pluginRuntime })
                .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
                .sort((left, right) => left.key.localeCompare(right.key));
            return JSON.stringify(actual) === JSON.stringify(expected)
                ? []
                : [`${code}: ${actual.length}/${expected.length} plugin-surface translation leaves`];
        });
        const untranslated = Object.values(auditTranslations({ en, locales }))
            .flatMap((report) => report.untranslatedStrings)
            .filter((entry) => entry.key.startsWith('pluginSurfaces.') || entry.key.startsWith('pluginRuntime.'));

        expect(mismatches).toEqual([]);
        expect(untranslated).toEqual([]);
    });

    it('keeps drop-refusal titles localized with their target in every supported locale', () => {
        const locales = [
            { code: 'ru', root: ru }, { code: 'pl', root: pl }, { code: 'es', root: es },
            { code: 'fr', root: fr }, { code: 'it', root: itLocale }, { code: 'pt', root: pt },
            { code: 'ca', root: ca }, { code: 'de', root: de }, { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant }, { code: 'ja', root: ja },
        ];
        const expected = flattenTranslationLeaves(en.entityDragDrop)
            .map((leaf) => `${leaf.key}:${leaf.kind}`).sort();
        const shapeMismatches = locales.flatMap(({ code, root }) => {
            const actual = flattenTranslationLeaves(root.entityDragDrop)
                .map((leaf) => `${leaf.key}:${leaf.kind}`).sort();
            return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [code];
        });
        const targetTitles = [
            'cantMoveTo', 'cantMoveAbove', 'cantMoveBelow', 'cantCopyTo', 'cantAddTo',
            'cantAttachTo', 'cantUploadTo', 'cantOpen', 'cantGoTo', 'cantPutUnder',
        ] as const;
        const target = 'DROP_TARGET_MARKER';
        const untranslatedOrMissingTargets = locales.flatMap(({ code, root }) => targetTitles.flatMap((key) => {
            const title = root.entityDragDrop.preview[key]({ target });
            return title.includes(target) && title !== en.entityDragDrop.preview[key]({ target })
                ? [] : [`${code}: ${key}`];
        }));
        const untranslatedSplitTitles = locales
            .filter(({ root }) => root.entityDragDrop.preview.cantSplitHere === en.entityDragDrop.preview.cantSplitHere)
            .map(({ code }) => code);

        expect(shapeMismatches).toEqual([]);
        expect(untranslatedOrMissingTargets).toEqual([]);
        expect(untranslatedSplitTitles).toEqual([]);
    });

    it('keeps permission-review semantics localized in every supported locale', () => {
        const locales = [
            { code: 'ru', root: ru },
            { code: 'pl', root: pl },
            { code: 'es', root: es },
            { code: 'fr', root: fr },
            { code: 'it', root: itLocale },
            { code: 'pt', root: pt },
            { code: 'ca', root: ca },
            { code: 'de', root: de },
            { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant },
            { code: 'ja', root: ja },
        ];
        const expected = flattenTranslationLeaves(en.pluginPermissions)
            .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
            .sort((left, right) => left.key.localeCompare(right.key));
        const shapeMismatches = locales.flatMap(({ code, root }) => {
            const actual = flattenTranslationLeaves(root.pluginPermissions)
                .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
                .sort((left, right) => left.key.localeCompare(right.key));
            return JSON.stringify(actual) === JSON.stringify(expected)
                ? []
                : [`${code}: ${actual.length}/${expected.length} permission-review translation leaves`];
        });
        const untranslatedStrings = Object.values(auditTranslations({ en, locales }))
            .flatMap((report) => report.untranslatedStrings)
            .filter((entry) => entry.key.startsWith('pluginPermissions.'))
            .map((entry) => `${entry.locale}: ${entry.key} = ${JSON.stringify(entry.value)}`);
        const englishSummary = en.pluginPermissions.accessibilitySummary({ details: 'DETAILS_MARKER' });
        const untranslatedSummaries = locales.flatMap(({ code, root }) => {
            const localized = root.pluginPermissions.accessibilitySummary({ details: 'DETAILS_MARKER' });
            return localized === englishSummary
                ? [`${code}: pluginPermissions.accessibilitySummary = ${JSON.stringify(localized)}`]
                : [];
        });

        expect(shapeMismatches).toEqual([]);
        expect(untranslatedStrings).toEqual([]);
        expect(untranslatedSummaries).toEqual([]);
    });

    it('keeps External Sessions copy complete without English fallback values', () => {
        const locales = [
            { code: 'ru', root: ru },
            { code: 'pl', root: pl },
            { code: 'es', root: es },
            { code: 'fr', root: fr },
            { code: 'it', root: itLocale },
            { code: 'pt', root: pt },
            { code: 'ca', root: ca },
            { code: 'de', root: de },
            { code: 'zh-Hans', root: zhHans },
            { code: 'zh-Hant', root: zhHant },
            { code: 'ja', root: ja },
        ];
        const expected = flattenTranslationLeaves(en.externalSessions)
            .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
            .sort((left, right) => left.key.localeCompare(right.key));
        const shapeMismatches = locales.flatMap(({ code, root }) => {
            const actual = flattenTranslationLeaves(root.externalSessions)
                .map((leaf) => ({ key: leaf.key, kind: leaf.kind }))
                .sort((left, right) => left.key.localeCompare(right.key));
            return JSON.stringify(actual) === JSON.stringify(expected)
                ? []
                : [`${code}: ${actual.length}/${expected.length} External Sessions translation leaves`];
        });
        const inheritedFunctionKeys = flattenTranslationLeaves(en.externalSessions)
            .filter((leaf) => leaf.kind === 'function')
            .flatMap((leaf) => locales.flatMap(({ code, root }) => (
                readTranslationLeaf(root, `externalSessions.${leaf.key}`) === leaf.value
                    ? [`${code}: externalSessions.${leaf.key}`]
                    : []
            )));
        const untranslatedStrings = Object.values(auditTranslations({ en, locales }))
            .flatMap((report) => report.untranslatedStrings)
            .filter((entry) => (
                entry.key.startsWith('externalSessions.')
                || EXTERNAL_SESSION_NEIGHBORING_STRING_KEYS.includes(
                    entry.key as typeof EXTERNAL_SESSION_NEIGHBORING_STRING_KEYS[number]
                )
            ))
            .filter((entry) => !EXTERNAL_SESSION_SAME_VALUE_BY_LOCALE[entry.key]?.has(entry.locale))
            .map((entry) => `${entry.locale}: ${entry.key} = ${JSON.stringify(entry.value)}`);
        const untranslatedFunctions = Object.entries(EXTERNAL_SESSION_FUNCTION_TRANSLATIONS)
            .flatMap(([key, args]) => {
                const englishSample = callSampledTranslation(readTranslationLeaf(en, key), args);
                return locales.flatMap(({ code, root }) => {
                    const localeSample = callSampledTranslation(readTranslationLeaf(root, key), args);
                    return englishSample && localeSample === englishSample
                        ? [`${code}: ${key} = ${JSON.stringify(localeSample)}`]
                        : [];
                });
            });
        const placeholderMismatches = Object.entries(EXTERNAL_SESSION_FUNCTION_TRANSLATIONS)
            .flatMap(([key, args]) => {
                const markers = args.flatMap((arg) => (
                    arg && typeof arg === 'object'
                        ? Object.values(arg).map(String)
                        : [String(arg)]
                ));
                return locales.flatMap(({ code, root }) => {
                    const localeSample = callSampledTranslation(readTranslationLeaf(root, key), args);
                    const missing = markers.filter((marker) => !localeSample?.includes(marker));
                    return missing.length > 0
                        ? [`${code}: ${key} missing ${missing.join(', ')}`]
                        : [];
                });
            });

        expect(shapeMismatches).toEqual([]);
        expect(inheritedFunctionKeys).toEqual([]);
        expect(untranslatedStrings).toEqual([]);
        expect(untranslatedFunctions).toEqual([]);
        expect(placeholderMismatches).toEqual([]);
    });

    it('keeps text-in-files Search copy complete without English fallback values', () => {
        const locales = [
            { code: 'ru', root: ru }, { code: 'pl', root: pl },
            { code: 'es', root: es }, { code: 'fr', root: fr },
            { code: 'it', root: itLocale }, { code: 'pt', root: pt },
            { code: 'ca', root: ca }, { code: 'de', root: de },
            { code: 'zh-Hans', root: zhHans }, { code: 'zh-Hant', root: zhHant },
            { code: 'ja', root: ja },
        ];
        const keys = [
            ...flattenTranslationLeaves(en.universalSearch.content).map((leaf) => `universalSearch.content.${leaf.key}`),
            'commandPalette.placeholder',
            'settingsKeyboard.commands.searchTextInFiles',
        ];
        const missingOrInherited = locales.flatMap(({ code, root }) => keys.flatMap((key) => {
            const value = readTranslationLeaf(root, key);
            const englishValue = readTranslationLeaf(en, key);
            if (typeof englishValue === 'function') {
                const params = { matches: 37, files: 13, name: 'quartz-repo', scope: 'quartz-repo' };
                const args = [params];
                const sample = callSampledTranslation(value, args);
                const englishSample = callSampledTranslation(englishValue, args);
                // Every parameter the English copy shows must survive in the translation.
                const shown = Object.values(params).map(String).filter((param) => englishSample?.includes(param));
                return typeof value === 'function' && value !== englishValue
                    && sample && (sample !== englishSample || findEnglishWords(code, sample.replaceAll(params.name, '')).length === 0)
                    && shown.every((param) => sample.includes(param))
                    ? []
                    : [`${code}: ${key}`];
            }
            return typeof value === 'string' && value.length > 0 && value !== englishValue
                ? []
                : [`${code}: ${key}`];
        }));
        expect(missingOrInherited).toEqual([]);
    });

    // A name, a command or a word the language really shares with English belongs in
    // tools/i18n/sharedWithEnglish.ts; anything else listed here needs a translation.
    it('leaves no English text in another language', () => {
        const report = auditTranslations({
            en,
            locales: [
                { code: 'ru', root: ru }, { code: 'pl', root: pl }, { code: 'es', root: es },
                { code: 'fr', root: fr }, { code: 'it', root: itLocale }, { code: 'pt', root: pt },
                { code: 'ca', root: ca }, { code: 'de', root: de }, { code: 'zh-Hans', root: zhHans },
                { code: 'zh-Hant', root: zhHant }, { code: 'ja', root: ja },
            ],
        });
        const english = new Map<string, string[]>();
        for (const [locale, { missingKeys, untranslatedStrings }] of Object.entries(report)) {
            for (const { key, value } of [...untranslatedStrings, ...missingKeys.map(({ key: missing }) => ({ key: missing, value: '(missing)' }))]) {
                const line = `${key} = ${JSON.stringify(value)}`;
                english.set(line, [...english.get(line) ?? [], locale]);
            }
        }

        expect([...english].map(([line, languages]) => `${languages.join(', ')}: ${line}`)).toEqual([]);
    });

    it('preserves provider and connection placeholders in every locale', () => {
        const locales = [en, ru, pl, es, itLocale, pt, ca, zhHans, zhHant, ja];
        const samples = [
            { key: 'settingsProviders.local.startManaged', args: { provider: 'PROVIDER_MARKER' }, markers: ['PROVIDER_MARKER'] },
            { key: 'settingsProviders.models.invalidModelIds', args: { ids: 'MODEL_IDS_MARKER' }, markers: ['MODEL_IDS_MARKER'] },
            { key: 'session.providerBinding.launchDefaultLabel', args: { provider: 'PROVIDER_MARKER' }, markers: ['PROVIDER_MARKER'] },
            { key: 'session.providerBinding.launchNamedLabel', args: { provider: 'PROVIDER_MARKER', connection: 'CONNECTION_MARKER' }, markers: ['PROVIDER_MARKER', 'CONNECTION_MARKER'] },
            { key: 'session.providerBinding.changedBody', args: { provider: 'PROVIDER_MARKER', connection: 'CONNECTION_MARKER' }, markers: ['PROVIDER_MARKER', 'CONNECTION_MARKER'] },
            { key: 'session.providerBinding.unavailableBody', args: { provider: 'PROVIDER_MARKER', connection: 'CONNECTION_MARKER' }, markers: ['PROVIDER_MARKER', 'CONNECTION_MARKER'] },
            { key: 'session.providerBinding.disabledBody', args: { provider: 'PROVIDER_MARKER', connection: 'CONNECTION_MARKER' }, markers: ['PROVIDER_MARKER', 'CONNECTION_MARKER'] },
            { key: 'session.providerBinding.incompatibleBody', args: { provider: 'PROVIDER_MARKER', connection: 'CONNECTION_MARKER' }, markers: ['PROVIDER_MARKER', 'CONNECTION_MARKER'] },
        ] as const;

        const missing = locales.flatMap((root, localeIndex) => samples.flatMap(({ key, args, markers }) => {
            const rendered = callSampledTranslation(readTranslationLeaf(root, key), [args]);
            return rendered && markers.every((marker) => rendered.includes(marker))
                ? []
                : [`locale ${localeIndex}: ${key}`];
        }));

        expect(missing).toEqual([]);
    });
});

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';


function needsTranslationCallSiteParse(
    text: string,
    english: ReadonlySet<string>,
    frameworkKeys: ReadonlySet<string> | undefined,
): boolean {
    // TypeScript accepts escaped identifiers and two whitespace characters outside JS \s.
    if (/\\u(?:0074|\{0*74\})/.test(text)) return true;
    const possibleCalls = /\bt[\s\u0085\u200b]*(?=\(|<|\?\.|\/[/*])/g;
    // A non-string first token cannot be a StringLiteral. Comments, escaped strings,
    // type arguments and optional calls take the syntax-tree path.
    const firstArgument = /\([\s\u0085\u200b]*(?:"([^"\\\r\n]*)"|'([^'\\\r\n]*)'|(?=[^"'/\s\u0085\u200b]))/y;
    for (const match of text.matchAll(possibleCalls)) {
        firstArgument.lastIndex = match.index + match[0].length;
        const argument = firstArgument.exec(text);
        if (!argument) return true;
        const key = argument[1] ?? argument[2];
        if (key !== undefined && !english.has(key) && !frameworkKeys?.has(key)) return true;
    }
    return false;
}

it('resolves literal translation call-site keys to English leaves', () => {
    const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
    const files: string[] = [];
    // Minified output of generateBundledPluginUiArtifacts.mjs (gitignored), not authored source.
    const generatedPluginUiArtifacts = join(repo, 'apps/ui/sources/sync/domains/plugins/availability/artifacts');
    function collect(dir: string): void {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const file = join(dir, entry.name);
            if (file === generatedPluginUiArtifacts) continue;
            if (entry.isDirectory()) collect(file);
            else if (/\.[cm]?[jt]sx?$/.test(file)) files.push(file);
        }
    }
    collect(join(repo, 'apps/ui/sources'));
    const pluginRoot = join(repo, 'packages/plugins');
    for (const plugin of readdirSync(pluginRoot, { withFileTypes: true })) {
        if (!plugin.isDirectory()) continue;
        const src = join(pluginRoot, plugin.name, 'src');
        try {
            if (readdirSync(src).includes('ui')) collect(join(src, 'ui'));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
    }
    const english = new Set(flattenTranslationLeaves(en).map(({ key }) => key));
    for (const key of Object.keys(englishBundle)) english.add(key);
    const frameworkKeys = new Set(Object.keys(resolvePluginUiFrameworkTranslations()));
    const missing = new Set<string>();
    for (const file of files.sort()) {
        const pluginFile = file.startsWith(pluginRoot + sep);
        const text = readFileSync(file, 'utf8');
        if (!/\bt\s*\(/.test(text)) continue;
        if (!needsTranslationCallSiteParse(text, english, pluginFile ? frameworkKeys : undefined)) continue;
        const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
        function visit(node: ts.Node): void {
            if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't'
                && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
                const key = node.arguments[0].text;
                if (!english.has(key) && !(pluginFile && frameworkKeys.has(key))) missing.add(`${relative(repo, file).split('\\').join('/')}:${key}`);
            }
            ts.forEachChild(node, visit);
        }
        visit(source);
    }
    expect([...missing].sort()).toEqual([]);
});

it('leaves no unfilled {{name}} in a sentence a person reads', () => {
    // The message template setting documents these names; the person types them.
    const typed = new Set(['MESSAGES', 'SELECTED_COUNT', 'SOURCE_SESSION_NAME']);
    const unfilled = Object.entries({ en, ru, pl, es, fr, it: itLocale, pt, ca, de, zhHans, zhHant, ja }).flatMap(([code, locale]) =>
        flattenTranslationLeaves(locale).flatMap(({ key, value }) => typeof value !== 'string' ? []
            : [...value.matchAll(/\{\{(\w+)\}\}/g)].filter(match => !typed.has(match[1]!)).map(match => `${code}:${key}:${match[1]}`)));
    expect(unfilled).toEqual([]);
});
