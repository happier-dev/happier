import * as React from 'react';
import { View } from 'react-native';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { Switch } from '@/components/ui/forms/Switch';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

export type SignedInLinkOperation = Readonly<{
    pending: boolean;
    failure: Readonly<{ error: unknown }> | null;
    perform(operation: () => void | Promise<void>, requiresEdit?: boolean): Promise<void>;
}>;

/** One link change at a time, and the last one's failure: shared by the switch and the link's own controls. */
export function useSignedInLinkOperation(disabled: boolean | undefined): SignedInLinkOperation {
    const [pending, setPending] = React.useState(false);
    const [failure, setFailure] = React.useState<Readonly<{ error: unknown }> | null>(null);
    const perform = async (operation: () => void | Promise<void>, requiresEdit = true) => {
        if ((requiresEdit && disabled) || pending) return;
        setPending(true); setFailure(null);
        try { await operation(); } catch (error) { setFailure({ error }); }
        finally { setPending(false); }
    };
    return { pending, failure, perform };
}

/** The issued link itself (its address and Copy, or Replace while it is on without one), and why a change failed. */
export function DocumentSignedInLinkDetails(props: Readonly<{
    value: boolean; shareUrl: string | null; scope: ServerAccountScope; idPrefix: string; disabled?: boolean;
    onReplace?: () => Promise<void>; operation: SignedInLinkOperation;
    presentFailure?: (error: unknown) => Readonly<{ message: string; code?: string; diagnosticDetail?: string }>;
    /** Why the link could not be read; a failed change replaces it. */
    issue?: Readonly<{ message: string; code?: string; diagnosticDetail?: string }> | null;
    /** What turning it off does, said over the live link. */
    note?: string;
}>) {
    const [copied, setCopied] = React.useState(false);
    const copy = useClipboardWrite(props.scope);
    const { pending, failure, perform } = props.operation;
    const issue = failure ? props.presentFailure?.(failure.error) : props.issue ?? undefined;
    if (!props.shareUrl && !(props.value && props.onReplace) && !failure && !issue) return null;
    return <View>
        {props.note && props.value ? <Text variant="meta">{props.note}</Text> : null}
        {props.shareUrl ? <>
            <Text selectable variant="body">{props.shareUrl}</Text>
            <RoundButton size="small" display="secondary" title={t(copied ? 'shareSheet.linkCopied' : 'shareSheet.copyLink')}
                testID={`${props.idPrefix}document-share-signed-in-link-copy`} onPress={() => {
                    void perform(async () => {
                        setCopied(false);
                        if (!await copy(props.shareUrl!)) throw new Error('clipboard_unavailable');
                        setCopied(true);
                    }, false);
                }} loading={pending} />
        </> : props.value && props.onReplace ? <RoundButton size="small" display="secondary"
            title={t('session.sharing.regeneratePublicLink')} loading={pending} disabled={props.disabled || pending}
            onPress={() => { void perform(props.onReplace!); }} /> : null}
        {issue?.diagnosticDetail ? <SurfaceStateCard size="line" kind="error" title={issue.message}
            diagnosticCode={issue.code} diagnosticDetail={issue.diagnosticDetail} accessibilitySemantics="status" />
            : failure || issue ? <Text variant="meta" accessibilityLiveRegion="polite">{issue?.message ?? t('botTemplates.unavailable')}</Text> : null}
    </View>;
}

export function DocumentSignedInLinkSection(props: Readonly<{
    value: boolean; onChange(value: boolean): void | Promise<void>; disabled?: boolean; shareUrl: string | null;
    scope: ServerAccountScope; idPrefix: string; onReplace?: () => Promise<void>;
    audience?: 'anonymous' | 'signed_in';
    presentFailure?: (error: unknown) => Readonly<{ message: string; code?: string; diagnosticDetail?: string }>;
}>) {
    const operation = useSignedInLinkOperation(props.disabled);
    const signedIn = props.audience !== 'anonymous';
    return <View>
        <Item title={t(signedIn ? 'botTemplates.signedInLink' : 'session.sharing.publicLink')}
            subtitle={t(signedIn ? 'botTemplates.signedInLinkDescription' : 'shareSheet.publicLink.description')}
            rightElement={signedIn ? <Switch testID={`${props.idPrefix}document-share-signed-in-link`} value={props.value}
                disabled={props.disabled || operation.pending} onValueChange={value => { void operation.perform(() => props.onChange(value)); }} /> : undefined} />
        {signedIn ? <Text variant="meta">{t('botTemplates.signedInLinkKeepsAccess')}</Text> : null}
        <DocumentSignedInLinkDetails value={props.value} shareUrl={props.shareUrl} scope={props.scope} idPrefix={props.idPrefix}
            disabled={props.disabled} operation={operation} presentFailure={props.presentFailure}
            {...(props.onReplace ? { onReplace: props.onReplace } : {})} />
    </View>;
}
