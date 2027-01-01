import { REPORT_CHART_KEY_ATTRIBUTE } from './reportChartLayout';

export const reportPdfScriptFixtures = [
    { heading: 'לקוחות', text: 'שלום 567.5 (Acme)', script: 'Hebrew', rtl: true, visual: '(Acme) 567.5 םולש' },
    { heading: 'العملاء', text: 'ليلى منصور (Acme) 567.5', script: 'Arabic', rtl: true, visual: '567.5 (Acme) روص' },
    { heading: 'รายชื่อลูกค้า', text: 'ประเทศไทยมีอาหารอร่อยและสถานที่สวยงาม', script: 'Thai', rtl: false, visual: 'ประเทศไทย' },
    { heading: 'ग्राहक', text: 'हिन्दी श्रद्धा प्रज्ञा क्षेत्र दृष्टि\u0964', script: 'Hindi', rtl: false, visual: 'िहन्दी' },
] as const;

export function reportPdfScriptInput({ heading, text }: (typeof reportPdfScriptFixtures)[number]) {
    const words = (text + ' ').repeat(7).trim();
    const chartKey = `${REPORT_CHART_KEY_ATTRIBUTE}="0"`;
    const chartSvg = '<svg><g ' + chartKey + '><text text-anchor="end" x="170" y="46" font-size="10">' + text + '</text>'
        + '<path d="M170 100 L250 40" fill="none" stroke="#2855d9" /></g></svg>';
    const markup = '<h1>Quarterly report</h1><table><tr><th>Label</th><th>' + heading + '</th><th>Total</th></tr>'
        + '<tr><td>Name</td><td>' + text + '</td><td>567.5</td></tr>'
        + '<tr><td>Wrapped</td><td>' + words + '</td><td>80</td></tr></table><h3 ' + chartKey + '>Chart</h3>';
    return { markup, chartSvg, asOf: '2026-12-25T06:00:00Z' };
}
