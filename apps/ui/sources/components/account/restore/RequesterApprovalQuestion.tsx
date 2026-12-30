import * as React from 'react';

import { ConnectFamilyFrame } from '@/components/connectFamily/ConnectFamilyFrame';
import type { ConnectFamilyPhase } from '@/components/connectFamily/ConnectFamilyHead';
import type { AuthRouteStepAction } from '@/components/onboarding/ui/AuthRouteStepFrame';
import { formatEnrollmentExpiryTime, type RequesterApprovalProblem } from '@/auth/pairing/pairingPresentation';
import { t } from '@/text';

export type RequesterApprovalStage =
    | Readonly<{ kind: 'checking' }>
    | Readonly<{ kind: 'ready' }>
    | Readonly<{ kind: 'adding' }>
    | Readonly<{ kind: 'problem'; problem: RequesterApprovalProblem; reason: string; title?: string }>;

const PHASES: Readonly<Record<RequesterApprovalStage['kind'], ConnectFamilyPhase>> = {
    checking: 'checking',
    ready: 'ready',
    adding: 'running',
    problem: 'problem',
};

/** The sheet's title: "Marta’s phone wasn’t added" — the device's own name, or the unnamed words when the code carried none. */
export function requesterDeviceNotAddedTitle(deviceLabel: string | null): string {
    return deviceLabel
        ? t('connect.requesterDeviceNotAddedTitleNamed', { device: deviceLabel })
        : t('connect.requesterDeviceNotAddedTitleUnnamed');
}

/** The confirmed decision as a sentence in the notice shown after leaving the sheet. */
export function requesterDeviceNotAddedSentence(deviceLabel: string | null): string {
    return deviceLabel
        ? t('connect.requesterDeviceNotAddedNamed', { device: deviceLabel })
        : t('connect.requesterDeviceNotAddedUnnamed');
}

/**
 * The connect family sheet shows the device label reported by the invite and the Home it would join.
 * Once the Home confirms the decision, the sheet closes and the previous screen shows the outcome.
 */
export function RequesterApprovalQuestion(props: Readonly<{
    stage: RequesterApprovalStage;
    deviceLabel: string | null;
    homeLabel: string;
    expiresAtMs: number | null;
    onAdd: () => Promise<void> | void;
    onDontAdd: () => Promise<void> | void;
    /** The sheet's close; absent while the Home is committing the approval. */
    onClose?: () => void;
    onTryAgain: () => Promise<void> | void;
    repairAction?: AuthRouteStepAction;
    repairContent?: React.ReactNode;
    onScanAgain: () => void;
    onOpenDevices: () => void;
    onGoHome: () => void;
}>) {
    const { stage } = props;
    const goHome: AuthRouteStepAction = { testID: 'restore-enrollment-go-home', label: t('terminal.goToHome'), onPress: props.onGoHome };
    const question = props.deviceLabel
        ? t('connect.addRequesterDeviceTitle', { device: props.deviceLabel })
        : t('connect.addRequesterDeviceUnnamedTitle');
    let title: string | undefined = question;
    let subtitle: string | undefined = t('connect.addRequesterDeviceLead', { home: props.homeLabel });
    let primary: AuthRouteStepAction | undefined;
    let secondary: AuthRouteStepAction | undefined;
    if (stage.kind === 'checking') {
        title = undefined;
        subtitle = undefined;
    } else if (stage.kind === 'ready') {
        primary = { testID: 'restore-enrollment-approve', label: t('connect.addRequesterDeviceUnnamed'), onPress: props.onAdd, iconName: null };
        secondary = { testID: 'restore-enrollment-cancel', label: t('connect.dontAddRequesterDevice'), onPress: props.onDontAdd };
    } else if (stage.kind === 'adding') {
        // Lab: the primary says Adding… and nothing else is offered until the Home answers.
        primary = {
            testID: 'restore-enrollment-adding',
            label: t('connect.addingRequesterDevice'),
            onPress: () => undefined,
            disabled: true,
            iconName: null,
        };
    } else {
        const { problem } = stage;
        const until = props.expiresAtMs === null ? null : formatEnrollmentExpiryTime(props.expiresAtMs);
        switch (problem.kind) {
            case 'expired':
                title = t('connect.requesterCodeExpiredTitle');
                subtitle = t('connect.requesterCodeExpiredBody');
                break;
            case 'already_added':
                title = t('connect.requesterAlreadyAddedTitle');
                subtitle = t('connect.requesterAlreadyAddedBody');
                break;
            case 'wrong_home':
                title = t('connect.requesterWrongHomeTitle');
                subtitle = t('connect.requesterDeviceWrongHomeBody');
                break;
            case 'unreachable':
                title = t('welcome.homeUnreachableTitle', { home: props.homeLabel });
                subtitle = until
                    ? t('connect.requesterUnreachableBody', { home: props.homeLabel, time: until })
                    : stage.reason;
                break;
            case 'unfinished':
            case 'refused':
                title = requesterDeviceNotAddedTitle(props.deviceLabel);
                subtitle = stage.reason;
                break;
        }
        if (stage.title) {
            title = stage.title;
            subtitle = stage.reason;
        }
        const next: AuthRouteStepAction | undefined = problem.next === 'try_again'
            ? { testID: 'restore-enrollment-retry', label: t('surfaceState.tryAgain'), onPress: props.onTryAgain, iconName: null }
            : problem.next === 'scan_again'
                ? { testID: 'restore-enrollment-scan-new', label: t('connect.scanRequesterAgain'), onPress: props.onScanAgain, iconName: null }
                : problem.next === 'open_devices'
                    ? { testID: 'restore-enrollment-open-devices', label: t('connect.openDevices'), onPress: props.onOpenDevices, iconName: null }
                    : undefined;
        primary = props.repairAction ?? next ?? { ...goHome, iconName: null };
        secondary = props.repairAction || next ? goHome : undefined;
    }
    return (
        <ConnectFamilyFrame
            end="phone"
            phase={PHASES[stage.kind]}
            testID="restore-requester-approval"
            title={title}
            subtitle={subtitle}
            problem={stage.kind === 'problem'}
            primary={primary}
            secondary={secondary}
            onBack={stage.kind === 'adding' ? undefined : props.onClose}
        >
            {props.repairContent}
        </ConnectFamilyFrame>
    );
}
