import { StyleSheet, type ViewStyle } from 'react-native';

/** Where a connector turns a corner it bends, never kinks. */
const ELBOW_RADIUS = 6;

/**
 * The one connector line every tree and map draws with: a hairline in the host's border ink, with a rounded elbow.
 * A map's rails leave from a card's mark and a list's guides run in the row's indent, so each caller places its own
 * lines; only the stroke, ink and corner are shared. `room` caps the corner where a turn has less space than its radius.
 */
export function resolveHappierTreeConnector(ink: string, room: number = ELBOW_RADIUS): Readonly<{
  stroke: number;
  line: ViewStyle;
  elbow: ViewStyle;
  elbowRadius: number;
}> {
  return {
    stroke: StyleSheet.hairlineWidth,
    line: { position: 'absolute', backgroundColor: ink },
    // A corner is one bordered box, so the turn is a rounded hairline rather than two lines meeting.
    elbow: { position: 'absolute', borderColor: ink },
    elbowRadius: Math.min(ELBOW_RADIUS, room),
  };
}
