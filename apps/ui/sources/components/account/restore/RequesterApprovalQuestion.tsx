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

/** The same fact as a sentence in a notice line ("Marta’s phone wasn’t added. Its code works until 9:22 PM."). */
export function requesterDeviceNotAddedSentence(deviceLabel: string | null): string {
    return deviceLabel
        ? t('connect.requesterDeviceNotAddedNamed', { device: deviceLabel })
        : t('connect.requesterDeviceNotAddedUnnamed');
}

/**
 * A new device's question (Plan 06 F5, connect lab `fam=phone`): "Add Marta’s phone?" on the connect family sheet with
 * the phone at the end of the line, Add phone / Don't add, Adding while the approval runs, and each problem with its
 * one way on beside Go to Home. The device is the one that made the code (its admitted invite); the Home is named by
 * its owner. Success is not drawn here: the approver closes back to where it was with one Added line.
 */
export function RequesterApprovalQuestion(props: Readonly<{
    stage: RequesterApprovalStage;
    deviceLabel: string | null;
    homeLabel: string;
    expiresAtMs: number | null;
    onAdd: () => Promise<void> | void;
    onDontAdd: () => void;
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
        // The primary names what the title asks about: the phone when the code named it, the device when it did not.
        // The press resolves when the approval settles, so the shared button carries its activity meanwhile.
        primary = { testID: 'restore-enrollment-approve', label: props.deviceLabel ? t('connect.addRequesterDevice') : t('connect.addRequesterDeviceUnnamed'), onPress: props.onAdd, iconName: null };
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
