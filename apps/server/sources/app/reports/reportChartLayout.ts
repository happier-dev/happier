// The report renderer writes the same item key on the heading and its SVG band.
export const REPORT_CHART_KEY_ATTRIBUTE = 'data-report-chart';

/** The chart picture of a report, shared by the mail's picture and the PDF: one band per chart, its name above its marks. */
export const REPORT_CHART_LAYOUT = {
    width: 640,
    /** One chart with its name, and the step from one chart to the next. */
    bandHeight: 256,
    /** Where the name's baseline sits in the band; the marks start below it. */
    nameY: 18,
    marksY: 28,
    /** The chart itself, with the room its marks leave at the bottom. */
    chartHeight: 220,
    plotHeight: 184,
    /** The values at the axis end just left of the marks. */
    plotX: 36,
    plotWidth: 592,
} as const;
