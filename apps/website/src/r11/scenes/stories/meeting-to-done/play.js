// Who plays it on Friday: exactly one of the two is chosen (data-who on the stage).
import { oneOf } from '../one-of.js';

export const play = (stage) => oneOf(stage);
