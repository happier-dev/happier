import * as React from 'react';

import { CreateSessionReviewSpecimen } from '@/components/dev/sessions/CreateSessionReviewSpecimen';

/** Dev-only: the Create session confirmation over this Account's first Machine; answering it creates nothing. */
export default function CreateSessionReviewDevScreen() {
    return <CreateSessionReviewSpecimen />;
}
