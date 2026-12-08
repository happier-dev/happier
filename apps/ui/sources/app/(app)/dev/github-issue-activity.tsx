import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { GithubIssueActivitySpecimen } from '@/components/dev/triage/GithubIssueActivitySpecimen';

/**
 * Dev-only: GitHub's issue detail on fixture reads (work-loop R3 `external-act` / `external-int`), for judging the
 * Activity comment box, public and Internal. `?width=` the content column the detail gets (default: the screen).
 */
export default function GithubIssueActivityDevScreen() {
  const params = useLocalSearchParams<{ width?: string }>();
  const width = Number(params.width);
  return (
    <GithubIssueActivitySpecimen
      width={Number.isFinite(width) && width > 0 ? width : null}
    />
  );
}
