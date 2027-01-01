import type { MachineAgentIsolationStatusV1 } from '@happier-dev/protocol/machines/agentIsolationV1';

export type MachineSharingCopy = Readonly<{
    title: string; description: string; recipientDescription: string; trustedOsLead: string; trustedOsDetail: string;
    /** A sharing request's own sentence. `{person}` is its subject and `{machine}` stands where people work "on" it, so the unnamed words fit both. */
    approval: Readonly<{ share: string; remove: string; prepareKeys: string; restrictSelf: string; accountAccessUnset: string;
        /** The same in few words, beside what the person may do ("Can use · Full for someone new"). */
        accountAccessUnsetFact: string; team: string; group: string;
        unnamed: Readonly<{ machine: string; account: string; team: string; group: string }> }>;
    memberUsersLead: string; memberUsersDetail: string; memberUsersPendingLead: string; memberUsersPendingDetail: string;
    recipientTrustLead: string; recipientTrustDetail: string; manageHelp: string; recipientEncryptionIncompatible: string;
    loading: string; readError: string; offline: string; offlineRecipient: string; asleep: string; asleepRecipient: string; approvalPending: string; denied: string; use: string; manage: string;
    allMembers: string; pending: string; shareAgainNeeded: string; incompatible: string; incompatibleHelp: string; plain: string;
    /** An encrypted Account whose original key can't receive a Machine key until its own first-use upgrade. */
    keyUpgradePending: string;
    saved: string; yourAccess: string;
    /** What a machine is, as the share sheet's identity line names it ("Machine · Linux · End-to-end encrypted"). */
    kind: string; ownHistory: string; through: string; leave: string; inherited: string; unavailable: string; saveFailed: string;
    /** A refused or unsent change: the access that was there still holds. */
    removeFailed: string; changeFailed: string;
    unsupportedOperation: string; outcomeUnknown: string;
    effectiveLoss: string; removalWork: string; leaveLoss: string; overlap: string; custodianProtected: string; revoked: string;
    unpublished: string; custodianOnly: string; upgradeRequired: string; unpublishedTag: string; unpublishedMember: string;
    destinations: Readonly<{ yours: string; created: string; shared: string; sharedWithoutOwner: string; owner: string; ownerOnly: string; pendingKey: string; sharedPurposeUnsupported: string;
        /** A Restricted Machine in the person's own Account (a hosted guest) that serves only its admitted Run. */
        runOnly: string }>;
    /** Machine grant access class: Full lets whoever controls the Machine read a recipient's Account; Restricted never sends it. */
    accessClass: Readonly<{ full: string; restricted: string; grantLabel: string; fullDetail: string; restrictedDetail: string;
        restrictedForMe: string; restrictedForMeDetail: string; reasonMachine: string; reasonSource: string; reasonDirect: string; reasonRestricted: string;
        reasonThrough: string; firstUseTitle: string; firstUseBody: string; firstUseContinue: string; firstUseRestrict: string; thisMachine: string;
        /** Before the first Session start the Home made scoped: what the Machine's owner can see, with no sign-in sent. */
        scopedStartTitle: string; scopedStartBody: string; scopedStartNoSignIn: string; scopedStartSignIn: string; scopedStartContinue: string }>;
    /** Guest execution without separate users: the people added run as the owner. */
    fallback: Readonly<{ lead: string;
        /** Said to the owner when sharing a Machine whose isolation is off: the people added work as them. */
        ownerLead: string;
        /** Follows `ownerLead` when this Machine also runs the owner's Home. */
        ownerHome: string; detail: string; offer: string; turnOn: string; previewing: string;
        reviewUsers: string; reviewFolders: string; reviewSessions: string; reviewAdmin: string; confirm: string;
        applying: string; alreadyOn: string; changed: string; reviewAgain: string; failed: string; locked: string;
        unknown: string; unavailable: string; approval: string;
        adminDisabled: string; adminCheckRequired: string; managedCliRequired: string;
        /** The open Tailscale administration socket, said only when the readiness owner names it (P11). */
        tailscaleSocketReachable: string;
        sudoPasswordRequired: string;
        prerequisites: Readonly<Record<Extract<MachineAgentIsolationStatusV1, { kind: 'unavailable' }>['code'], string>> }>;
    terminals: Readonly<{ projectEmpty: string; opening: string; sharedOsLead: string; sharedOsDetail: string; denied: string;
        rootDenied: string; offline: string; openUnknown: string; unavailable: string; failed: string }>;
    terminalAuthority: Readonly<{
        unknown: string; unknownDetail: string; administrator: string; ordinary: string;
        lastReportedAdministrator: string; lastReportedOrdinary: string; member: string; sharedAgent: string;
        separateHostRights: string; hostDetail: string; serviceHost: string; serviceDetail: string;
    }>;
}>;

/** Locale-owned templates retain the typed interpolation contract. */
export function createMachineSharingTranslations(copy: MachineSharingCopy) {
    const format = (value: string, parameters: Readonly<Record<string, string>>) =>
        value.replace(/\{(machine|person|people|work|audience|team|owner|platform|draft|current|given|name)\}/g, (match, name: string) => parameters[name] ?? match);
    const machine = (value: string) => (parameters: Readonly<{ machine: string }>) => format(value, parameters);
    return { machines: { sharing: {
        title: copy.title, description: machine(copy.description), recipientDescription: machine(copy.recipientDescription),
        trustedOsLead: machine(copy.trustedOsLead), trustedOsDetail: machine(copy.trustedOsDetail),
        approval: {
            share: (parameters: Readonly<{ person: string; machine: string }>) => format(copy.approval.share, parameters),
            remove: (parameters: Readonly<{ person: string; machine: string }>) => format(copy.approval.remove, parameters),
            prepareKeys: machine(copy.approval.prepareKeys), restrictSelf: machine(copy.approval.restrictSelf),
            accountAccessUnset: copy.approval.accountAccessUnset, accountAccessUnsetFact: copy.approval.accountAccessUnsetFact,
            team: (parameters: Readonly<{ name: string }>) => format(copy.approval.team, parameters),
            group: (parameters: Readonly<{ name: string }>) => format(copy.approval.group, parameters),
            unnamed: copy.approval.unnamed,
        },
        memberUsersLead: machine(copy.memberUsersLead), memberUsersDetail: machine(copy.memberUsersDetail),
        memberUsersPendingLead: machine(copy.memberUsersPendingLead), memberUsersPendingDetail: machine(copy.memberUsersPendingDetail),
        recipientTrustLead: machine(copy.recipientTrustLead), recipientTrustDetail: machine(copy.recipientTrustDetail),
        manageHelp: machine(copy.manageHelp), loading: machine(copy.loading),
        readError: machine(copy.readError), offline: machine(copy.offline), offlineRecipient: machine(copy.offlineRecipient), asleep: machine(copy.asleep), asleepRecipient: machine(copy.asleepRecipient), approvalPending: copy.approvalPending, denied: machine(copy.denied),
        use: copy.use, manage: copy.manage, allMembers: copy.allMembers, pending: machine(copy.pending), shareAgainNeeded: machine(copy.shareAgainNeeded),
        incompatible: (parameters: Readonly<{ machine: string; person: string }>) => format(copy.incompatible, parameters),
        incompatibleHelp: (parameters: Readonly<{ person: string }>) => format(copy.incompatibleHelp, parameters),
        keyUpgradePending: (parameters: Readonly<{ machine: string; person: string }>) => format(copy.keyUpgradePending, parameters),
        plain: copy.plain, saved: copy.saved, yourAccess: copy.yourAccess, kind: copy.kind, ownHistory: machine(copy.ownHistory),
        through: (parameters: Readonly<{ audience: string }>) => format(copy.through, parameters),
        leave: copy.leave, inherited: (parameters: Readonly<{ audience: string }>) => format(copy.inherited, parameters),
        unavailable: machine(copy.unavailable),
        unsupportedOperation: copy.unsupportedOperation, outcomeUnknown: copy.outcomeUnknown,
        saveFailed: (parameters: Readonly<{ person: string; draft: string; current: string }>) => format(copy.saveFailed, parameters),
        removeFailed: (parameters: Readonly<{ person: string; machine: string }>) => format(copy.removeFailed, parameters), changeFailed: copy.changeFailed,
        effectiveLoss: (parameters: Readonly<{ people: string; machine: string }>) => format(copy.effectiveLoss, parameters),
        removalWork: (parameters: Readonly<{ person: string; work: string; machine: string }>) => format(copy.removalWork, parameters),
        leaveLoss: machine(copy.leaveLoss), overlap: copy.overlap,
        revoked: (parameters: Readonly<{ owner: string; machine: string }>) => format(copy.revoked, parameters),
        custodianProtected: copy.custodianProtected,
        unpublished: machine(copy.unpublished), custodianOnly: machine(copy.custodianOnly), upgradeRequired: machine(copy.upgradeRequired),
        unpublishedTag: copy.unpublishedTag,
        unpublishedMember: (parameters: Readonly<{ machine: string; person: string }>) => format(copy.unpublishedMember, parameters),
        accessClass: {
            full: copy.accessClass.full, restricted: copy.accessClass.restricted, grantLabel: copy.accessClass.grantLabel,
            fullDetail: machine(copy.accessClass.fullDetail), restrictedDetail: copy.accessClass.restrictedDetail,
            restrictedForMe: copy.accessClass.restrictedForMe,
            restrictedForMeDetail: machine(copy.accessClass.restrictedForMeDetail), reasonMachine: machine(copy.accessClass.reasonMachine),
            reasonSource: (parameters: Readonly<{ audience: string }>) => format(copy.accessClass.reasonSource, parameters),
            reasonDirect: (parameters: Readonly<{ owner: string }>) => format(copy.accessClass.reasonDirect, parameters),
            reasonRestricted: copy.accessClass.reasonRestricted,
            reasonThrough: (parameters: Readonly<{ audience: string }>) => format(copy.accessClass.reasonThrough, parameters),
            firstUseTitle: (parameters: Readonly<{ owner: string }>) => format(copy.accessClass.firstUseTitle, parameters),
            firstUseBody: (parameters: Readonly<{ owner: string; machine: string }>) => format(copy.accessClass.firstUseBody, parameters),
            firstUseContinue: copy.accessClass.firstUseContinue, firstUseRestrict: copy.accessClass.firstUseRestrict,
            thisMachine: copy.accessClass.thisMachine,
            scopedStartTitle: (parameters: Readonly<{ owner: string }>) => format(copy.accessClass.scopedStartTitle, parameters),
            scopedStartBody: ({ sendsSignIn, ...parameters }: Readonly<{ owner: string; machine: string; sendsSignIn: boolean }>) => format(copy.accessClass.scopedStartBody,
                { ...parameters, given: format(sendsSignIn ? copy.accessClass.scopedStartSignIn : copy.accessClass.scopedStartNoSignIn, parameters) }),
            scopedStartNoSignIn: copy.accessClass.scopedStartNoSignIn,
            scopedStartContinue: copy.accessClass.scopedStartContinue,
        },
        fallback: {
            lead: machine(copy.fallback.lead), ownerLead: machine(copy.fallback.ownerLead), ownerHome: copy.fallback.ownerHome, detail: machine(copy.fallback.detail), offer: machine(copy.fallback.offer),
            turnOn: copy.fallback.turnOn, previewing: machine(copy.fallback.previewing), reviewUsers: machine(copy.fallback.reviewUsers),
            reviewFolders: copy.fallback.reviewFolders, reviewSessions: machine(copy.fallback.reviewSessions),
            reviewAdmin: machine(copy.fallback.reviewAdmin), confirm: copy.fallback.confirm, applying: machine(copy.fallback.applying),
            alreadyOn: copy.fallback.alreadyOn, changed: machine(copy.fallback.changed), reviewAgain: copy.fallback.reviewAgain,
            failed: copy.fallback.failed, locked: machine(copy.fallback.locked), unknown: machine(copy.fallback.unknown),
            unavailable: machine(copy.fallback.unavailable), approval: copy.fallback.approval,
            adminDisabled: copy.fallback.adminDisabled, adminCheckRequired: copy.fallback.adminCheckRequired,
            managedCliRequired: copy.fallback.managedCliRequired, tailscaleSocketReachable: copy.fallback.tailscaleSocketReachable,
            sudoPasswordRequired: copy.fallback.sudoPasswordRequired,
            prerequisites: copy.fallback.prerequisites,
        },
    }, destinations: {
        recipientEncryptionIncompatible: copy.recipientEncryptionIncompatible,
        yours: copy.destinations.yours, created: copy.destinations.created,
        shared: (parameters: Readonly<{ team: string }>) => format(copy.destinations.shared, parameters),
        sharedWithoutOwner: copy.destinations.sharedWithoutOwner,
        owner: (parameters: Readonly<{ owner: string; platform: string }>) => format(copy.destinations.owner, parameters),
        ownerOnly: (parameters: Readonly<{ owner: string }>) => format(copy.destinations.ownerOnly, parameters),
        pendingKey: copy.destinations.pendingKey, sharedPurposeUnsupported: copy.destinations.sharedPurposeUnsupported,
        runOnly: copy.destinations.runOnly,
    }, terminals: {
        projectEmpty: copy.terminals.projectEmpty, opening: copy.terminals.opening, sharedOsLead: machine(copy.terminals.sharedOsLead), sharedOsDetail: machine(copy.terminals.sharedOsDetail),
        denied: copy.terminals.denied, rootDenied: copy.terminals.rootDenied, offline: copy.terminals.offline,
        openUnknown: copy.terminals.openUnknown, unavailable: copy.terminals.unavailable, failed: copy.terminals.failed,
        authority: { ...copy.terminalAuthority, serviceHost: ({ rights }: { rights: string }) => copy.terminalAuthority.serviceHost.replace('{rights}', rights) },
    } } };
}
