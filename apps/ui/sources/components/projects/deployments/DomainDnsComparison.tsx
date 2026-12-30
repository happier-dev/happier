import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { DeploymentDomainDnsComparisonV1 } from '@happier-dev/protocol/deployments/deploymentDomainV1';

import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';

type DomainDnsComparisonInput = Readonly<{
  comparison?: DeploymentDomainDnsComparisonV1;
  mismatch: boolean;
  generated?: boolean;
}>;

/** What opens the comparison: "Points elsewhere" for a mismatch, else the DNS check itself. */
export function domainDnsComparisonTitle(mismatch: boolean): string {
  return mismatch ? t('projects.deployments.editors.domainDnsPointsElsewhere') : t('projects.deployments.domainDnsCheck');
}

/**
 * What Happier expects, what the name answers, and the next step (lab servers-ia round 3 Q9), as the shared fact strip
 * draws three facts. Every value is the explicit DNS check's own authorized result. An address row opens it beneath
 * the row, the row's whole width (Collection `peek`); the add-address check opens it in place (`DomainDnsComparison`).
 * Both boxes are bounded, so the strip's own wrap decides: side by side where they fit, a fact that doesn't takes its
 * own line (a phone's long answer, the remedy), and a value wraps inside it, never clipped.
 */
export function DomainDnsComparisonFacts(props: DomainDnsComparisonInput) {
  const { comparison } = props;
  const facts = React.useMemo((): FactStripFact[] => {
    const unavailable = t('projects.deployments.editors.domainDnsEvidenceUnavailable');
    const answered = comparison?.answered;
    // A family the resolver did not answer is unread (null); an answered family with no records is said as such.
    const records = !answered || (answered.A === null && answered.AAAA === null) ? unavailable : [
      answered.A === null ? `A ${unavailable}` : answered.A.length > 0 ? `A ${answered.A.join(', ')}` : null,
      answered.AAAA === null ? `AAAA ${unavailable}` : answered.AAAA.length > 0 ? `AAAA ${answered.AAAA.join(', ')}` : null,
    ].filter((part): part is string => part !== null).join(' · ') || t('projects.deployments.editors.domainDnsNoRecords');
    return [
      { key: 'expected', testID: 'deployment-domain-dns-comparison.expected', label: t('projects.deployments.editors.domainDnsExpected'),
        value: comparison?.expectedIpv4 ? `A ${comparison.expectedIpv4}` : unavailable },
      { key: 'answered', testID: 'deployment-domain-dns-comparison.answered', label: t('projects.deployments.editors.domainDnsPointsAt'),
        value: records, ...(props.mismatch && answered ? { tone: 'attention' as const } : {}) },
      ...(props.mismatch ? [{ key: 'next', testID: 'deployment-domain-dns-comparison.next', label: t('common.next'),
        value: props.generated ? t('projects.deployments.editors.domainDnsGeneratedNext') : t('projects.deployments.editors.domainDnsNext') }] : []),
    ];
  }, [comparison, props.generated, props.mismatch]);
  return <FactStrip testID="deployment-domain-dns-comparison.facts" facts={facts} />;
}

/** The add-address check's comparison: "Points elsewhere" opens it in place under the check's own result. */
export function DomainDnsComparison(props: DomainDnsComparisonInput & Readonly<{ onOpen?: () => void }>) {
  const [expanded, setExpanded] = React.useState(false);
  return <ExpandableItem testID="deployment-domain-dns-comparison" expanded={expanded} onExpandedChange={open => {
    setExpanded(open);
    if (open) props.onOpen?.();
  }} header={state => <Item {...state.headerProps} title={domainDnsComparisonTitle(props.mismatch)} />}>
    <View style={styles.facts}>
      <DomainDnsComparisonFacts mismatch={props.mismatch} {...(props.comparison ? { comparison: props.comparison } : {})}
        {...(props.generated === undefined ? {} : { generated: props.generated })} />
    </View>
  </ExpandableItem>;
}

const styles = StyleSheet.create((theme) => ({
  facts: { paddingVertical: theme.space.s8 },
}));
