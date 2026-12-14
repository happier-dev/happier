import {
    NOTIFICATION_QUESTION_CHOICES,
    PUSH_NOTIFICATION_ACTION_IDS,
    PUSH_NOTIFICATION_CATEGORY_IDS,
    NOTIFICATION_READY_QUICK_PROMPT_ACTIONS,
    readNotificationReadyQuickPrompts,
    resolveReadyQuickPromptCategoryId,
} from '@happier-dev/protocol';
import { t } from '@/text';
import type { ExpoNotificationsModule } from '@/utils/platform/loadExpoNotifications';
import { notificationPermissionActionsOpenApp } from './notificationBackgroundTaskState';

export type ConfigureNotificationCategoriesOptions = Readonly<{
    /**
     * Every configured completion quick-prompt set. Category identifiers are
     * derived from the exact prompt labels, so each configured set needs its
     * own category before a push naming it can render action buttons.
     */
    quickPromptSets?: readonly unknown[];
}>;

/**
 * Expo's iOS category setters read and replace the entire category set, so two
 * overlapping registrations can each drop the other's categories. Every caller
 * queues behind the previous complete pass.
 */
let categoryRegistrationTail: Promise<void> = Promise.resolve();

export function configureNotificationCategories(
    Notifications: Pick<ExpoNotificationsModule, 'setNotificationCategoryAsync'>,
    platform: string,
    options?: ConfigureNotificationCategoriesOptions,
): Promise<void> {
    const run = categoryRegistrationTail
        .then(() => registerNotificationCategories(Notifications, platform, options))
        .catch((error) => {
            console.warn('[notifications] Notification category registration failed', error);
        });
    categoryRegistrationTail = run;
    return run;
}

async function registerNotificationCategories(
    Notifications: Pick<ExpoNotificationsModule, 'setNotificationCategoryAsync'>,
    platform: string,
    options?: ConfigureNotificationCategoriesOptions,
): Promise<void> {
    if (platform === 'web') return;
    const opensAppToForeground = await notificationPermissionActionsOpenApp(platform);
    // Saved credentials retain their existing WHEN_UNLOCKED protection.
    const permissionOptions = {
        opensAppToForeground,
        ...(platform === 'ios' ? { isAuthenticationRequired: true } : {}),
    };
    const viewDiffOptions = { opensAppToForeground: true };

    // Expo docs recommend avoiding ':' and '-' in category identifiers.
    // Our category ids live in `@happier-dev/protocol` so the CLI push payload and app registration stay in sync.
    // Expo's iOS setters read and replace the entire category set. Register
    // categories in sequence so concurrent initial reads cannot lose a sibling.
    await Notifications.setNotificationCategoryAsync(PUSH_NOTIFICATION_CATEGORY_IDS.permissionRequestV1, [
        {
            identifier: PUSH_NOTIFICATION_ACTION_IDS.permissionAllowV1,
            buttonTitle: t('notifications.actions.allow'),
            options: permissionOptions,
        },
        {
            identifier: PUSH_NOTIFICATION_ACTION_IDS.permissionDenyV1,
            buttonTitle: t('notifications.actions.deny'),
            options: { ...permissionOptions, isDestructive: true },
        },
        {
            identifier: PUSH_NOTIFICATION_ACTION_IDS.permissionViewDiffV1,
            buttonTitle: t('notifications.actions.viewDiff'),
            options: viewDiffOptions,
        },
    ]).catch(() => { console.warn('[notifications] Permission notification category registration unavailable'); });
    // Strict local-only never receives a diff, so its category must not offer
    // a button that would promise relayed code.
    await Notifications.setNotificationCategoryAsync(PUSH_NOTIFICATION_CATEGORY_IDS.permissionRequestStrictV1, [
        {
            identifier: PUSH_NOTIFICATION_ACTION_IDS.permissionAllowV1,
            buttonTitle: t('notifications.actions.allow'),
            options: permissionOptions,
        },
        {
            identifier: PUSH_NOTIFICATION_ACTION_IDS.permissionDenyV1,
            buttonTitle: t('notifications.actions.deny'),
            options: { ...permissionOptions, isDestructive: true },
        },
    ]).catch(() => { console.warn('[notifications] Strict permission category registration unavailable'); });
    await Notifications.setNotificationCategoryAsync(PUSH_NOTIFICATION_CATEGORY_IDS.userActionRequestV1, [
        {
            identifier: PUSH_NOTIFICATION_ACTION_IDS.userActionOpenV1,
            buttonTitle: t('notifications.actions.answer'),
            options: { opensAppToForeground: true },
        },
    ]).catch(() => { console.warn('[notifications] Answer notification category registration unavailable'); });
    for (const [index, { categoryId }] of NOTIFICATION_QUESTION_CHOICES.entries()) {
        await Notifications.setNotificationCategoryAsync(categoryId, NOTIFICATION_QUESTION_CHOICES.slice(0, index + 1).map(({ actionId }, choice) => ({
            identifier: actionId, buttonTitle: String(choice + 1), options: permissionOptions,
        }))).catch(() => { console.warn('[notifications] Question choice category registration unavailable'); });
    }
    await Notifications.setNotificationCategoryAsync(PUSH_NOTIFICATION_CATEGORY_IDS.questionTextV1, [{
        identifier: PUSH_NOTIFICATION_ACTION_IDS.questionTextV1,
        buttonTitle: t('notifications.actions.questionReply'),
        options: permissionOptions,
        textInput: { submitButtonTitle: t('notifications.actions.questionReply'), placeholder: t('notifications.actions.questionPlaceholder') },
    }]).catch(() => { console.warn('[notifications] Question reply category registration unavailable'); });

    const registeredQuickPromptCategories = new Set<string>();
    for (const promptSet of options?.quickPromptSets ?? []) {
        const categoryId = resolveReadyQuickPromptCategoryId(promptSet);
        const prompts = readNotificationReadyQuickPrompts(promptSet);
        if (!categoryId || prompts.length === 0 || registeredQuickPromptCategories.has(categoryId)) continue;
        registeredQuickPromptCategories.add(categoryId);
        await Notifications.setNotificationCategoryAsync(categoryId, prompts.map((prompt, index) => ({
            identifier: NOTIFICATION_READY_QUICK_PROMPT_ACTIONS[index]!.actionId,
            buttonTitle: prompt.label,
            // Sending runs in the app because the outbound message must be
            // sealed by the account/session encryption owner.
            options: { opensAppToForeground: true },
        }))).catch(() => { console.warn('[notifications] Ready quick-prompt category registration unavailable'); });
    }
}
