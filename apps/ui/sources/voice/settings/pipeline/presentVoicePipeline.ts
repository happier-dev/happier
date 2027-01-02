import type { IconName } from '@/components/ui/icons/Icon';
import { getLanguageDisplayNameForCode } from '@/constants/Languages';
import { getPreferredLanguage, t } from '@/text';
import type { VoiceRoleReadiness } from '@/voice/registry/readiness';
import type { VoiceSettingsPipeline, VoiceSettingsPipelineStep } from '@/voice/settings/projectVoiceSettingsPipeline';
import { localizeVoiceDisclosure } from '@/voice/settings/projectVoiceProcessingDisclosures';

import type { VoiceReadinessTone } from './VoiceReadinessGlyph';
import { isVoiceReadinessCouldNotCheck, resolveVoiceProviderReadinessPresentation } from '../panels/voiceProviderReadinessPresentation';

/** Resolves the dynamic keys a readiness fact carries (its reason and recovery action). */
type Translate = (key: string, params?: { service: string; machine?: string }) => string;

export type VoicePipelineStepPresentation = Readonly<{
    key: string;
    roleLabel: string;
    roles: VoiceSettingsPipelineStep['roles'];
    engine: VoiceSettingsPipelineStep['engine'];
    name: string;
    where: string;
    whereIcon: IconName;
    readiness: Readonly<{
        code: VoiceRoleReadiness['code'];
        role: VoiceRoleReadiness['role'];
        tone: Exclude<VoiceReadinessTone, 'ready' | 'unknown'>;
        message: string;
        recoveryAction: VoiceRoleReadiness['recoveryAction'] | null;
        actionLabel: string | null;
        progress: number | null;
        selectedAgent?: VoiceRoleReadiness['selectedAgent'];
    }> | null;
}>;

export type VoicePipelinePresentation = Readonly<{
    tone: VoiceReadinessTone;
    statusWord: string;
    steps: readonly VoicePipelineStepPresentation[];
    /** A readiness fact that belongs to the whole service rather than one step, said once under the steps. */
    card: VoicePipelineStepPresentation['readiness'];
}>;

function roleLabel(role: VoiceSettingsPipelineStep['roles'][number]): string {
    switch (role) {
        case 'hear': return t('settingsVoice.pages.pipeline.hear');
        case 'think': return t('settingsVoice.pages.pipeline.think');
        case 'speak': return t('settingsVoice.pages.pipeline.speak');
        case 'write':
        default: return t('settingsVoice.pages.pipeline.write');
    }
}

/**
 * How one role's readiness reads, the same on every Voice page (DESIGN.md "One attention colour").
 * Voice is an optional capability, so a step that is not set up yet — chosen or not — reads quietly,
 * `needs_setup`: its word and its action, never the attention amber, which belongs to an attempt the
 * person made that cannot run (the presence owns that). Waiting on something outside the person's
 * hands (a chosen computer offline, a feature its Home owner controls) is `waiting`; a real install is
 * the working cell; a step that cannot work here is `blocked`. Unknown has not been checked.
 */
export function resolveVoiceReadinessTone(readiness: VoiceRoleReadiness | null): VoiceReadinessTone | null {
    if (!readiness) return null;
    switch (readiness.status) {
        case 'ready':
            return 'ready';
        case 'installing':
            return 'working';
        case 'unavailable':
            // Withdrawn Machine presence has an explicit Retry through the Home
            // reader; it is not an unobserved service prerequisite to hide.
            if (readiness.code.startsWith('execution_machine_')) return 'waiting';
            if (readiness.code.endsWith('_unknown')) return 'unknown';
            return readiness.code === 'server_feature_disabled'
                ? 'waiting'
                : 'needs_setup';
        case 'incompatible':
            return readiness.code.startsWith('execution_machine_') ? 'waiting' : 'blocked';
        case 'needs_setup':
        default:
            // No machine chosen yet is setup; only a chosen one that went away is waiting outside.
            return readiness.code.startsWith('execution_machine_') && readiness.code !== 'execution_machine_missing'
                ? 'waiting'
                : 'needs_setup';
    }
}

/** A readiness tone in one short word (a card's status, an engine row's tag); unknown has no word. */
export function resolveVoiceReadinessWord(tone: VoiceReadinessTone | null): string | null {
    switch (tone) {
        case 'ready': return t('settingsVoice.pages.pipeline.ready');
        case 'needs_setup': return t('voice.readiness.short.needsSetup');
        case 'blocked': return t('settingsVoice.pages.pipeline.needsYou');
        case 'working': return t('settingsVoice.pages.pipeline.working');
        case 'waiting': return t('settingsVoice.pages.pipeline.waiting');
        default: return null;
    }
}

export function resolveVoicePipelineWhere(step: VoiceSettingsPipelineStep): Readonly<{ text: string; icon: IconName }> {
    // What is called from here or from the Voice computer but processed elsewhere is never said to stay there.
    if (step.processing === 'device_speech') return { text: t('settingsVoice.pages.privacy.deviceAudio'), icon: 'laptop' };
    if (step.processing === 'cloud') return {
        text: step.destination ? localizeVoiceDisclosure(step.destination) : t('settingsVoice.pages.pipeline.inTheCloud'), icon: 'cloud',
    };
    switch (step.placement.kind) {
        case 'machine':
            return {
                text: step.placement.machineName
                    ? t('settingsVoice.pages.pipeline.onMachine', { machine: step.placement.machineName })
                    : t('settingsVoice.pages.pipeline.onVoiceComputer'),
                icon: 'desktop',
            };
        case 'cloud':
            return { text: t('settingsVoice.pages.pipeline.inTheCloud'), icon: 'cloud' };
        case 'session':
            return { text: t('settingsVoice.pages.pipeline.inTheSession'), icon: 'chat-circle' };
        case 'message':
            // The hub says which language text is written in; the Dictation page sets it right below.
            if (step.placement.language === undefined) {
                return { text: t('settingsVoice.pages.pipeline.intoYourMessage'), icon: 'chat' };
            }
            return {
                text: t('settingsVoice.pages.pipeline.messageLanguage', {
                    language: step.placement.language
                        // A base tag ("fr") is named like a full one ("fr-FR"): by the language owner.
                        ? getLanguageDisplayNameForCode(step.placement.language, getPreferredLanguage())
                        : t('settingsVoice.pages.pipeline.languageAutomatic'),
                }),
                icon: 'translate',
            };
        case 'this_device':
        default:
            return { text: t('settingsVoice.pages.pipeline.onThisDevice'), icon: 'laptop' };
    }
}


function presentReadiness(readiness: VoiceRoleReadiness, translate: Translate, progress: number | null, service: string, machineName?: string): VoicePipelineStepPresentation['readiness'] {
    const tone = resolveVoiceReadinessTone(readiness);
    if (!tone || tone === 'ready' || (tone === 'unknown' && !isVoiceReadinessCouldNotCheck(readiness))) return null;
    const copy = resolveVoiceProviderReadinessPresentation(readiness, translate, service, { machineName });
    return {
        code: readiness.code,
        role: readiness.role,
        tone: tone === 'unknown' ? 'waiting' : tone,
        message: copy.summary,
        recoveryAction: readiness.recoveryAction === 'none' ? null : readiness.recoveryAction,
        actionLabel: copy.action,
        progress: tone === 'working' ? progress : null,
        selectedAgent: readiness.code === 'agent_signed_out' || readiness.code.startsWith('runtime_') ? readiness.selectedAgent : undefined,
    };
}

type ReadinessPresentation = VoicePipelineStepPresentation['readiness'];

function isSameFact(left: ReadinessPresentation, right: ReadinessPresentation | undefined): boolean {
    return Boolean(left && right) && left!.progress === null && right!.progress === null
        && left!.message === right!.message && left!.recoveryAction === right!.recoveryAction;
}

/** Voice has one machine: whatever is wrong with it or its route is one cause with one fix, however many steps use it. */
function isVoiceMachineCause(code: VoiceRoleReadiness['code']): boolean {
    return code.startsWith('execution_machine_') || code.startsWith('daemon_');
}

export function presentVoicePipeline(
    pipeline: VoiceSettingsPipeline,
    translate: Translate,
    cardReadiness: VoiceRoleReadiness | null = null,
    serviceTitle?: string,
): VoicePipelinePresentation {
    const steps = pipeline.steps.map((step, index): VoicePipelineStepPresentation => {
        const where = resolveVoicePipelineWhere(step);
        const progress = step.progress && step.progress.total > 0
            ? Math.max(0, Math.min(1, step.progress.done / step.progress.total))
            : null;
        return {
            key: `${index}:${step.roles.join('-')}`,
            roleLabel: step.roles.map(roleLabel).join(' · '),
            roles: step.roles,
            engine: step.engine,
            name: step.engine.title,
            where: where.text,
            whereIcon: where.icon,
            readiness: step.readiness ? presentReadiness(step.readiness, translate, progress, step.engine.title,
                step.placement.kind === 'machine' ? step.placement.machineName : undefined) : null,
        };
    });
    // Borrow only the step's display context; the service keeps its own readiness and remedy.
    const serviceStep = cardReadiness ? pipeline.steps.find(step => step.readiness?.code === cardReadiness.code
        && step.readiness.providerId === cardReadiness.providerId && step.readiness.reasonKey === cardReadiness.reasonKey) : undefined;
    const serviceFact = cardReadiness ? presentReadiness(cardReadiness, translate, null,
        serviceStep?.engine.title ?? serviceTitle ?? pipeline.steps[0]?.engine.title ?? t('voicePresence.title'),
        serviceStep?.placement.kind === 'machine' ? serviceStep.placement.machineName : undefined) : null;
    const needYou = steps.filter((step) => step.readiness?.tone === 'blocked').length;
    const toSetUp = steps.some((step) => step.readiness?.tone === 'needs_setup');
    // One cause, one line: when every step says the same thing, or some of them wait for the one Voice machine,
    // the card says it once and those steps stay quiet. Any other cause two steps share is each step's own (its
    // model, its key) and leads to its own fix, so it stays with the step.
    const shared = steps.map((step) => step.readiness).find((fact) => {
        const count = steps.filter((step) => isSameFact(step.readiness, fact)).length;
        return count > 1 && (count === steps.length || isVoiceMachineCause(fact!.code));
    }) ?? null;
    const shownSteps = shared
        ? steps.map((step) => (isSameFact(step.readiness, shared) ? { ...step, readiness: null } : step)) : steps;
    // One message per state: a step that already says the service's fact keeps it, the card line is not repeated.
    const card = shared ?? (serviceFact && steps.some((step) => step.readiness?.message === serviceFact.message
        && step.readiness.recoveryAction === serviceFact.recoveryAction) ? null : serviceFact);
    const overallReadiness = cardReadiness ?? pipeline.readiness;
    const overall = resolveVoiceReadinessTone(overallReadiness);
    const activity = overallReadiness ? resolveVoiceProviderReadinessPresentation(overallReadiness, translate,
        serviceTitle, { resolving: pipeline.credentialResolving === true }) : null;
    const tone: VoiceReadinessTone = activity?.checking ? 'working' : needYou > 0 || overall === 'blocked'
        ? 'blocked' : toSetUp ? 'needs_setup' : overall ?? 'unknown';
    // Every fact still open is a check that could not complete: the page says that once, not "Needs setup".
    const open = [overallReadiness, ...pipeline.steps.map((step) => step.readiness)]
        .filter((fact): fact is VoiceRoleReadiness => Boolean(fact) && fact!.status !== 'ready');
    const couldNotCheck = open.length > 0 && open.every(isVoiceReadinessCouldNotCheck);
    const statusWord = activity?.checking ? activity.summary
        : couldNotCheck ? t('voice.readiness.short.cantCheck')
        : serviceFact
        ? resolveVoiceReadinessWord(serviceFact.tone)!
        : needYou > 1
        ? t('settingsVoice.pages.pipeline.stepsNeedYou', { count: needYou })
        : needYou === 1
            ? t('settingsVoice.pages.pipeline.oneStepNeedsYou')
            : toSetUp
            ? t('voice.readiness.short.needsSetup')
            : overall === 'ready'
                ? t('settingsVoice.pages.pipeline.ready')
                : overall === 'working'
                    ? t('settingsVoice.pages.pipeline.working')
                    : overall === 'waiting'
                        ? t('settingsVoice.pages.pipeline.waiting')
                        : t('settingsVoice.pages.pipeline.notChecked');
    return { tone, statusWord, steps: shownSteps, card };
}
