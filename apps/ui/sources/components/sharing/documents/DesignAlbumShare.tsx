import * as React from 'react';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { t } from '@/text';

/** What the Share window needs to know about a set of photos. A repository Design has no question of its own. */
export type DesignAlbumShare = Readonly<{
    photoCount: number;
    sharerName?: string;
    question?: Readonly<{
        saved: string;
        error: string | null;
        setReviewQuestion(question: string): void;
        /** Saves what is typed; false when it could not be saved. */
        commit(): Promise<boolean>;
    }>;
}>;

/** What somebody gets with these photos. It stands in the window before anybody is added. A published link asks what its copy asks. */
export function describeDesignAlbum(album: DesignAlbumShare, to: Readonly<{ name?: string; link?: boolean; asks?: boolean; comments: boolean }>): string {
    return t('shareSheet.album.sees', { count: album.photoCount, fromYou: album.sharerName !== undefined,
        ...(to.name ? { name: to.name } : {}), ...(to.link ? { link: true } : {}),
        ...(to.comments ? { can: to.asks ?? Boolean(album.question?.saved) ? 'answer' as const : 'write' as const } : {}) });
}

/** The one question a set of photos is sent with, on both tabs. It is saved when the field is left. */
export function DesignAlbumQuestionField({ question, disabled, testID }: Readonly<{
    question: NonNullable<DesignAlbumShare['question']>; disabled?: boolean; testID: string;
}>): React.ReactElement {
    const { saved, setReviewQuestion, commit } = question;
    const [text, setText] = React.useState(saved);
    React.useEffect(() => { setText(saved); }, [saved]);
    return <FieldItem label={t('shareSheet.album.ask')}>
        <FieldTextInput testID={testID} value={text} accessibilityLabel={t('shareSheet.album.ask')} editable={!disabled}
            error={question.error} returnKeyType="done" onSubmitEditing={() => { void commit(); }} onBlur={() => { void commit(); }}
            onChangeText={next => { setText(next); setReviewQuestion(next); }} />
    </FieldItem>;
}
