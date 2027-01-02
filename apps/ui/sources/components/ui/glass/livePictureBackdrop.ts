import * as React from 'react';

/**
 * True inside a surface that draws a live picture (a shared screen or browser page) under its own
 * controls. That picture is arbitrary pixels, a white page under dark-theme ink or a black terminal under
 * light-theme ink, so the quiet ink of a glass surface there takes the stronger step it takes over any picture.
 * A dark bar leaves its clear glass there too, for the coat every other floating surface carries.
 */
export const GlassLivePictureBackdropContext = React.createContext(false);
