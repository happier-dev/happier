import { HAPPIER_WORK_STATUS_BUCKET_LABEL_KEYS, HAPPIER_WORK_STATUS_BUCKETS } from '@happier-dev/plugin-ui/presentation';

import { describeWorkStatusBucket } from '@/components/work/status/workStatusBuckets';
import { t } from '@/text';

/**
 * The host-reserved `happier.plugin-ui.*` strings: the chrome plugin-ui's own components draw (form submit, a
 * list's overflow, a pushed detail's back control), in the app's locale. One owner for every same-realm mount —
 * a plugin surface projects them after its author strings so a plugin cannot replace a fixed host action, and a
 * core page rendering public components reads the same set.
 */
export function resolvePluginUiFrameworkTranslations(): Readonly<Record<string, string>> {
    return {
        'happier.triage.operation.mergeWithoutPreview': t('ui.pluginUi.mergeWithoutPreview', { switchLabel: '{switchLabel}' }),
        'happier.plugin-ui.capture.notCaptured': t('ui.pluginUi.captureNotCaptured'),
        'happier.plugin-ui.capture.maskedParameters': t('ui.pluginUi.captureMaskedParameters'),
        'happier.plugin-ui.capture.queryError': t('ui.pluginUi.captureQueryError'),
        'happier.plugin-ui.capture.transactionOutcome': t('ui.pluginUi.captureTransactionOutcome'),
        'happier.plugin-ui.capture.transaction': t('ui.pluginUi.captureTransaction'),
        'happier.plugin-ui.capture.transactionCommitted': t('ui.pluginUi.captureTransactionCommitted'),
        'happier.plugin-ui.capture.transactionRolledBack': t('ui.pluginUi.captureTransactionRolledBack'),
        'happier.plugin-ui.capture.transactionIncomplete': t('ui.pluginUi.captureTransactionIncomplete'),
        'happier.plugin-ui.capture.older': t('ui.pluginUi.captureShowOlder'),
        'happier.plugin-ui.capture.statement': t('ui.pluginUi.captureStatement'),
        'happier.plugin-ui.capture.queries': t('ui.pluginUi.captureQueries'),
        'happier.plugin-ui.capture.noQueries': t('ui.pluginUi.captureNoQueries'),
        'happier.plugin-ui.capture.unnamedQuery': t('ui.pluginUi.captureStatement'),
        'happier.plugin-ui.date-range.start-date': t('ui.pluginUi.boardDateRange.startDate'),
        'happier.plugin-ui.date-range.start-time': t('ui.pluginUi.boardDateRange.startTime'),
        'happier.plugin-ui.date-range.end-date': t('ui.pluginUi.boardDateRange.endDate'),
        'happier.plugin-ui.date-range.end-time': t('ui.pluginUi.boardDateRange.endTime'),
        'happier.plugin-ui.date-range.clear': t('ui.pluginUi.boardDateRange.clear'),
        'happier.plugin-ui.database-values.type.text': t('ui.pluginUi.boardDatabaseValues.text'),
        'happier.plugin-ui.database-values.type.integer': t('ui.pluginUi.boardDatabaseValues.integer'),
        'happier.plugin-ui.database-values.type.decimal': t('ui.pluginUi.boardDatabaseValues.decimal'),
        'happier.plugin-ui.database-values.type.float': t('ui.pluginUi.boardDatabaseValues.float'),
        'happier.plugin-ui.database-values.type.boolean': t('ui.pluginUi.boardDatabaseValues.boolean'),
        'happier.plugin-ui.database-values.type.json': t('ui.pluginUi.boardDatabaseValues.json'),
        'happier.plugin-ui.database-values.type.binary': t('ui.pluginUi.boardDatabaseValues.binary'),
        'happier.plugin-ui.database-values.type.temporal': t('ui.pluginUi.boardDatabaseValues.temporal'),
        'happier.plugin-ui.database-values.type': t('ui.pluginUi.boardDatabaseValues.type', { position: '{position}' }),
        'happier.plugin-ui.database-values.value': t('ui.pluginUi.boardDatabaseValues.value', { position: '{position}' }),
        'happier.plugin-ui.database-values.native-type': t('ui.pluginUi.boardDatabaseValues.nativeType'),
        'happier.plugin-ui.database-values.remove-position': t('ui.pluginUi.boardDatabaseValues.removePosition', { position: '{position}' }),
        'happier.plugin-ui.database-values.add': t('ui.pluginUi.boardDatabaseValues.add'),
        'happier.plugin-ui.database-values.clear': t('ui.pluginUi.boardDatabaseValues.clear'),
        'happier.plugin-ui.database-values.remove': t('common.remove'),
        'happier.plugin-ui.form.submit': t('common.submit'),
        'happier.plugin-ui.form.cancel': t('common.cancel'),
        'happier.plugin-ui.common.cancel': t('common.cancel'),
        // A mixed form marks its optional fields; required ones carry no mark.
        'happier.plugin-ui.form.optional': t('common.optional'),
        'happier.plugin-ui.form.required': t('projects.scripts.environment.required'),
        'happier.plugin-ui.action.execute': t('common.run'),
        'happier.plugin-ui.action.copy': t('common.copy'),
        'happier.plugin-ui.action.open': t('common.open'),
        'happier.plugin-ui.action.copied': t('common.copied'),
        'happier.plugin-ui.action.refresh': t('common.refresh'),
        // The public `ApprovalPendingNotice`: the same words as Happier's own waiting notices.
        'happier.plugin-ui.approvalPending.title': t('settingsProvidersCollection.approvalPendingTitle'),
        'happier.plugin-ui.approvalPending.open': t('settingsProvidersCollection.openApproval'),
        // The public `ApprovalFields`: its exact ids fold behind the same words as Happier's own approvals.
        'happier.plugin-ui.approvalFields.technicalDetails': t('approvals.technicalDetails'),
        // The public social previews: an approval card and a plugin's post queue read one post the same way.
        'happier.plugin-ui.social.altMissing': t('actionConfirmations.postAltMissing'),
        'happier.plugin-ui.social.lengthOf': t('actionConfirmations.postLengthOf', { count: '{count}', max: '{max}' }),
        'happier.plugin-ui.social.from': t('actionConfirmations.postLinkFrom', { domain: '{domain}' }),
        // What a refused Action means, for a page that shows `useExecutePluginAction`'s message.
        'happier.plugin-ui.action.error.failed': t('ui.pluginUi.actionFailed'),
        'happier.plugin-ui.action.error.unavailable': t('ui.pluginUi.actionUnavailable'),
        'happier.plugin-ui.action.error.denied': t('ui.pluginUi.actionDenied'),
        'happier.plugin-ui.action.error.stale': t('ui.pluginUi.actionStale'),
        'happier.plugin-ui.action.error.noAnswer': t('ui.pluginUi.actionNoAnswer'),
        // The public `AgentActionButton`: one split for every agent action (owner ruling 2026-11-07).
        'happier.plugin-ui.agentAction.options': t('ui.pluginUi.agentActionOptions', { action: '{action}' }),
        'happier.plugin-ui.agentAction.startNow': t('ui.pluginUi.agentActionStartNow'),
        'happier.plugin-ui.agentAction.addInstructions': t('ui.pluginUi.agentActionAddInstructions'),
        'happier.plugin-ui.agentAction.edit': t('ui.pluginUi.agentActionEdit'),
        'happier.plugin-ui.state.loading': t('ui.pluginUi.loading'),
        // The public `ValueChange`: one staged value read aloud as one sentence ("status changed from open to paid").
        'happier.plugin-ui.valueChange.changed': t('ui.pluginUi.valueChangeChanged', { label: '{label}', before: '{before}', after: '{after}' }),
        'happier.plugin-ui.valueChange.set': t('ui.pluginUi.valueChangeSet', { label: '{label}', after: '{after}' }),
        // The one filter menu and token line (`CollectionFilterMenu`, polish lab filters:menu), in every collection.
        'happier.plugin-ui.collection.filter.title': t('sessionsList.filterButton'),
        'happier.plugin-ui.collection.filter.add': t('sessionsList.filterMenuSearch'),
        'happier.plugin-ui.collection.filter.valueSearch': t('sessionsList.filterValueSearch', { field: '{field}' }),
        'happier.plugin-ui.collection.filter.is': t('sessionsList.conditionOpIs'),
        'happier.plugin-ui.collection.filter.isNot': t('sessionsList.conditionOpIsNot'),
        'happier.plugin-ui.collection.filter.before': t('sessionsList.conditionOpBefore'),
        'happier.plugin-ui.collection.filter.after': t('sessionsList.conditionOpAfter'),
        'happier.plugin-ui.collection.filter.between': t('sessionsList.conditionOpBetween'),
        'happier.plugin-ui.collection.filter.unavailable': t('sessionsList.conditionUnavailable'),
        'happier.plugin-ui.collection.filter.remove': t('sessionsList.conditionRemove', { field: '{field}' }),
        'happier.plugin-ui.collection.filter.noValues': t('sessionsList.filterNoValues', { field: '{field}' }),
        'happier.plugin-ui.collection.filter.unknownValue': t('sessionsList.filterUnknownValue', { field: '{field}' }),
        'happier.plugin-ui.collection.filter.loadingValues': t('ui.pluginUi.loading'),
        'happier.plugin-ui.collection.filter.views': t('sessionsList.filterViews'),
        'happier.plugin-ui.collection.filter.saveView': t('sessionsList.filterSaveView'),
        'happier.plugin-ui.collection.filter.saveAsView': t('sessionsList.filterSaveAsView'),
        'happier.plugin-ui.collection.filter.date': t('sessionsList.reminders.dateLabel'),
        'happier.plugin-ui.collection.filter.time': t('sessionsList.reminders.timeLabel'),
        'happier.plugin-ui.collection.filter.from': t('sessionsList.conditionTimeFrom'),
        'happier.plugin-ui.collection.filter.to': t('sessionsList.conditionTimeTo'),
        'happier.plugin-ui.collection.filter.apply': t('common.apply'),
        'happier.plugin-ui.state.refreshing': t('pluginSurfaces.state.refreshing.title'),
        'happier.plugin-ui.state.stale': t('pluginSurfaces.state.stale.title'),
        'happier.plugin-ui.state.empty': t('ui.pluginUi.empty'),
        'happier.plugin-ui.state.error': t('ui.pluginUi.error'),
        'happier.plugin-ui.state.details': t('common.details'),
        'happier.plugin-ui.chart.pointName': t('common.name'),
        'happier.plugin-ui.usage.soFar': t('session.transcriptNavigation.soFar'),
        'happier.plugin-ui.state.collapseDetails': t('common.collapse'),
        'happier.plugin-ui.state.retry': t('common.retry'),
        // A template: the public `FreshnessLine` puts its time into `{time}`, keeping each locale's order.
        'happier.plugin-ui.state.asOf': t('surfaceState.asOf', { time: '{time}' }),
        'happier.plugin-ui.list.moreActions': t('ui.pluginUi.moreActions'),
        // The list's way out of multi-selection: the app's own "Done".
        'happier.plugin-ui.list.finishSelection': t('common.done'),
        'happier.plugin-ui.resize.label': t('ui.resizableDockedPane.resizeA11y'),
        'happier.plugin-ui.resize.hint': t('ui.resizableDockedPane.resizeHint'),
        // Translation functions interpolate this numeric parameter verbatim; the component fills the template.
        'happier.plugin-ui.resize.value': t('ui.resizableDockedPane.resizeValue', { px: '{px}' as unknown as number }),
        'happier.plugin-ui.collection.board.empty': t('ui.pluginUi.collectionEmpty'),
        'happier.plugin-ui.collection.board.columns': t('ui.pluginUi.collectionColumns'),
        'happier.plugin-ui.collection.peekAction': t('ui.pluginUi.collectionPeek'),
        'happier.plugin-ui.collection.resizeColumn': t('ui.pluginUi.collectionResizeColumn', { title: '{title}' }),
        // The key line under a list: what each key does there.
        'happier.plugin-ui.collection.hint.move': t('ui.pluginUi.collectionHint.move'),
        'happier.plugin-ui.collection.hint.open': t('ui.pluginUi.collectionHint.open'),
        'happier.plugin-ui.collection.hint.close': t('ui.pluginUi.collectionHint.close'),
        'happier.plugin-ui.collection.hint.columns': t('ui.pluginUi.collectionHint.columns'),
        'happier.plugin-ui.collection.hint.cards': t('ui.pluginUi.collectionHint.cards'),
        'happier.plugin-ui.collection.hint.table': t('ui.pluginUi.collectionHint.table'),
        'happier.plugin-ui.collection.hint.select': t('ui.pluginUi.collectionHint.select'),
        'happier.plugin-ui.collection.hint.peek': t('ui.pluginUi.collectionHint.peek'),
        'happier.plugin-ui.collection.hint.back': t('ui.pluginUi.collectionHint.back'),
        'happier.plugin-ui.collection.hint.anything': t('ui.pluginUi.collectionHint.anything'),
        'happier.plugin-ui.select.choose': t('common.choose'),
        // A template: a multiple choice names how many are chosen, and the plugin-ui field fills `{count}`.
        'happier.plugin-ui.select.count': t('pluginSurfaces.selectCount'),
        'happier.plugin-ui.select.empty': t('settingsAgents.noOptionsAvailable'),
        'happier.plugin-ui.select.search': t('common.search'),
        'happier.plugin-ui.select.customValue': t('pluginSurfaces.selectCustomValue'),
        'happier.plugin-ui.select.noMatches': t('common.noMatches'),
        'happier.plugin-ui.detailsPane.back': t('common.back'),
        // The public `SessionCard`: a Session's name as Happier says it, before and after it is read.
        'happier.plugin-ui.sessionCard.untitled': t('session.untitled'),
        'happier.plugin-ui.sessionCard.reading': t('common.loading'),
        'happier.plugin-ui.sessionCard.missing': t('errors.sessionNotFound'),
        'happier.plugin-ui.sessionCard.unavailable': t('common.unavailable'),
        // A hosted Review uses the same copy as the app's Review, including its count grammar.
        'happier.plugin-ui.review.heading': t('detailsSurface.review.title'),
        'happier.plugin-ui.review.suggestedFix': t('reviewWalkthrough.detail.suggestedFix'),
        'happier.plugin-ui.review.at': t('reviewWalkthrough.detail.revisionAt'),
        // Whether a pull request's Review still describes its head: PRHEAD's current/moved/unknown decision, said quietly.
        'happier.plugin-ui.review.status.moved': t('reviewWalkthrough.detail.headMoved'),
        'happier.plugin-ui.review.status.headUnknown': t('reviewWalkthrough.detail.headUnknown'),
        // A moved pull request's new-round offer (plan 03 U3-A1213): its range, both scopes and the round owner's refusals.
        'happier.plugin-ui.review.status.range': t('reviewWalkthrough.detail.newCommitsRange', { range: '{range}' }),
        'happier.plugin-ui.review.glance.rangeQuality': t('reviewWalkthrough.detail.rangeQuality', { score: '{score}', range: '{range}' }),
        'happier.plugin-ui.review.newCommits.since': t('reviewWalkthrough.detail.newCommitsSince', { range: '{range}' }),
        'happier.plugin-ui.review.newCommits.review': t('reviewWalkthrough.detail.reviewNewCommits'),
        'happier.plugin-ui.review.newCommits.allChanges': t('reviewWalkthrough.detail.reviewAllChanges'),
        'happier.plugin-ui.review.newCommits.refusal.no_new_commits': t('reviewWalkthrough.detail.newCommitsNone', { from: '{from}' }),
        'happier.plugin-ui.review.newCommits.refusal.no_changes_in_scope': t('reviewWalkthrough.detail.newCommitsNoScopedChanges'),
        'happier.plugin-ui.review.newCommits.refusal.baseline_unavailable': t('reviewWalkthrough.detail.newCommitsBaselineUnavailable'),
        'happier.plugin-ui.review.newCommits.refusal.baseline_not_ancestor': t('reviewWalkthrough.detail.newCommitsRewritten', { from: '{from}' }),
        'happier.plugin-ui.review.open': t('reviewWalkthrough.detail.openReview'),
        'happier.plugin-ui.review.unavailable': t('reviewWalkthrough.detail.failedTitle'),
        'happier.plugin-ui.review.glance.running': t('reviewWalkthrough.detail.glanceRunning'),
        'happier.plugin-ui.review.glance.failed': t('reviewWalkthrough.detail.glanceFailed'),
        'happier.plugin-ui.review.glance.noFindings': t('reviewWalkthrough.detail.glanceNoFindings'),
        'happier.plugin-ui.review.glance.partialNoFindings': t('reviewWalkthrough.detail.glancePartialNoFindings'),
        'happier.plugin-ui.review.glance.requestedFromYou': t('reviewWalkthrough.detail.requestedFromYou'),
        'happier.plugin-ui.review.glance.waitingForRequiredPerson': t('reviewWalkthrough.detail.glanceWaitingForRequired'),
        'happier.plugin-ui.review.glance.allDecided': t('reviewWalkthrough.detail.glanceAllDecided'),
        'happier.plugin-ui.review.glance.toDecide.one': t('reviewWalkthrough.detail.glanceToDecide', { count: 1 }),
        // Current Review locales either special-case 1 or interpolate; preserve their other-count template.
        'happier.plugin-ui.review.glance.toDecide.other': t('reviewWalkthrough.detail.glanceToDecide', { count: '{count}' as unknown as number }),
        'happier.plugin-ui.review.glance.findingsCount.one': t('reviewWalkthrough.detail.findingsCount', { count: 1 }),
        'happier.plugin-ui.review.glance.findingsCount.other': t('reviewWalkthrough.detail.findingsCount', { count: '{count}' as unknown as number }),
        'happier.plugin-ui.modalHeader.close': t('common.close'),
        // A segmented choice whose value follows a default announces it ("Ask, default").
        'happier.plugin-ui.segmented.inherited': t('capabilities.detail.inheritedValue'),
        // Templates: the public `PresenceCapsule` puts the agent's name into `{agent}`.
        'happier.plugin-ui.presence.stopping': t('browserPresence.stopping', { agent: '{agent}' }),
        'happier.plugin-ui.presence.stoppingDetail': t('browserPresence.stoppingDetail'),
        'happier.plugin-ui.presence.youHaveControl': t('browserPresence.youHaveControl'),
        'happier.plugin-ui.presence.pausedUntilHandBack': t('browserPresence.pausedUntilHandBack', { agent: '{agent}' }),
        'happier.plugin-ui.presence.stopUnconfirmed': t('browserPresence.stopUnconfirmed'),
        'happier.plugin-ui.presence.lastActionMayHaveLanded': t('browserPresence.lastActionMayHaveLanded', { agent: '{agent}' }),
        'happier.plugin-ui.presence.takeControl': t('browserPresence.takeControl'),
        'happier.plugin-ui.presence.handBack': t('browserPresence.handBack'),
        'happier.plugin-ui.presence.checkAgain': t('browserPresence.checkAgain'),
        'happier.plugin-ui.presence.watch': t('browserTool.watch'),
        // The public `ReturnedAnswerQuote`: the same words core's own returned answers use.
        ...Object.fromEntries(([['answer', 'answered'], ['pass', 'passed'], ['failed', 'failed'], ['cancelled', 'cancelled'],
            ['terminal_no_result', 'noResult']] as const).map(([outcome, copy]) => [`happier.plugin-ui.returnedAnswer.outcome.${outcome}`, t(`session.returnedAnswer.${copy}`)])),
        'happier.plugin-ui.returnedAnswer.open': t('session.returnedAnswer.open'),
        'happier.plugin-ui.returnedAnswer.information': t('session.returnedAnswer.asInformation'),
        'happier.plugin-ui.returnedAnswer.yourQuestion': t('session.returnedAnswer.yourQuestion'),
        'happier.plugin-ui.returnedAnswer.askedFromHere': t('session.returnedAnswer.askedFromHere'),
        'happier.plugin-ui.returnedAnswer.openQuestion': t('session.returnedAnswer.openQuestion'),
        'happier.plugin-ui.returnedAnswer.questionUnavailable': t('session.returnedAnswer.questionUnavailable'),
        'happier.plugin-ui.returnedAnswer.showMore': t('session.returnedAnswer.showMore'),
        'happier.plugin-ui.returnedAnswer.showLess': t('session.returnedAnswer.showLess'),
        // The public `AccountByline`: You, a member without a name and a former member, as core's own transcript names them.
        'happier.plugin-ui.accountActor.you': t('message.accountActorYou'),
        'happier.plugin-ui.accountActor.former': t('message.accountActorFormerMember'),
        'happier.plugin-ui.accountActor.unnamed': t('message.accountActorUnnamedMember'),
        // A template: the byline puts the localized name into `{name}`.
        'happier.plugin-ui.accountActor.supporterRing': t('planSurface.ringTitle'),
        'happier.plugin-ui.accountActor.sentBy': t('message.accountActorSentBy', { name: '{name}' }),
        // The public `FollowPolicyEditor`: presets, what each means, and every Follow event's name, in the app's words.
        ...resolveFollowPolicyEditorTranslations(),
        // The Work status bucket labels, from the one label owner core's own lists read.
        ...Object.fromEntries(HAPPIER_WORK_STATUS_BUCKETS.map((bucket) => [
            HAPPIER_WORK_STATUS_BUCKET_LABEL_KEYS[bucket],
            describeWorkStatusBucket(bucket),
        ])),
    };
}

const FOLLOW_EVENT_COPY = {
    needs_you: 'needsYou', 'needs_you.decision': 'decision', 'needs_you.approval': 'approval', 'needs_you.blocked': 'blocked',
    finished: 'finished', failed_or_stopped: 'failedOrStopped', stalled: 'stalled', update_posted: 'updatePosted',
    person_wrote: 'personWrote', goal_changed: 'goalChanged', message: 'message',
} as const;
const FOLLOW_EVENT_DESCRIPTION_COPY = { needs_you: 'needsYou', failed_or_stopped: 'failedOrStopped', person_wrote: 'personWrote' } as const;

function resolveFollowPolicyEditorTranslations(): Readonly<Record<string, string>> {
    const key = 'happier.plugin-ui.follow';
    return {
        [`${key}.presetLabel`]: t('session.follow.policyEditor.presetLabel'),
        [`${key}.customTitle`]: t('session.follow.policyEditor.customTitle'),
        ...Object.fromEntries((['everything', 'important', 'quiet', 'custom'] as const).flatMap((preset) => [
            [`${key}.preset.${preset}`, t(`session.follow.policy.${preset}`)],
            [`${key}.presetDescription.${preset}`, t(`session.follow.policyEditor.presetDescription.${preset}`)],
        ])),
        ...Object.fromEntries((['off', 'quiet', 'interrupt'] as const).map((delivery) => [`${key}.delivery.${delivery}`, t(`session.follow.policyEditor.delivery.${delivery}`)])),
        // A Session receiver gets the same two channels as Wake and Next turn.
        [`${key}.session.presetLabel`]: t('session.follow.policyEditor.session.presetLabel'),
        ...Object.fromEntries((['everything', 'important', 'quiet', 'custom'] as const).map((preset) => [`${key}.session.presetDescription.${preset}`, t(`session.follow.policyEditor.session.presetDescription.${preset}`)])),
        ...Object.fromEntries((['interrupt', 'quiet'] as const).map((delivery) => [`${key}.session.delivery.${delivery}`, t(`session.follow.policyEditor.session.delivery.${delivery}`)])),
        ...Object.fromEntries(Object.entries(FOLLOW_EVENT_COPY).map(([id, copy]) => [`${key}.event.${id}`, t(`session.follow.policyEditor.events.${copy}`)])),
        ...Object.fromEntries(Object.entries(FOLLOW_EVENT_DESCRIPTION_COPY).map(([id, copy]) => [`${key}.eventDescription.${id}`, t(`session.follow.policyEditor.eventDescriptions.${copy}`)])),
    };
}
