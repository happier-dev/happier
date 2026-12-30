import * as React from 'react';
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg';

export type MiniPageArt = 'form' | 'shelf' | 'letter' | 'basket' | 'checkout';

/** The paper of a drawn website. It keeps its own colours in both themes, as somebody's website does. */
export const SITE_PAPER = { page: '#FBF6EC', sheet: '#EFE2CE', ink: '#3B2A1F', line: '#DCCFB9', soft: '#C9B99F', field: '#FFFFFF',
    clay: '#D98A74', honey: '#E7CE8B', sage: '#A9BF9C', sky: '#A9BECB', apricot: '#E5AF85' } as const;
const P = SITE_PAPER;

function Pot({ x, y, scale = 1 }: Readonly<{ x: number; y: number; scale?: number }>) {
    return (
        <G transform={`translate(${x} ${y}) scale(${scale})`}>
            <Ellipse cx={0} cy={9.5} rx={11} ry={1.6} fill="#000000" opacity={0.12} />
            <Path d="M7 -2 Q14 -4 13 2 Q12 6 6 6" fill="none" stroke="#FFFDF8" strokeWidth={2} />
            <Path d="M-8 0 Q-13 -1 -14 -7 L-11.5 -7 Q-10 -4 -7 -4 Z" fill="#FFFDF8" />
            <Path d="M-8 -3 Q0 -9 8 -3 Q11 9 4 9 L-4 9 Q-11 9 -8 -3 Z" fill="#FFFDF8" />
            <Circle cx={0} cy={-7.5} r={1.7} fill="#B7843C" />
        </G>
    );
}

function Cup({ x, y, scale = 1 }: Readonly<{ x: number; y: number; scale?: number }>) {
    return (
        <G transform={`translate(${x} ${y}) scale(${scale})`}>
            <Ellipse cx={0} cy={7.5} rx={8} ry={1.3} fill="#000000" opacity={0.12} />
            <Path d="M6 -3 Q12 -3 10 1 Q9 4 5 4" fill="none" stroke="#FFFDF8" strokeWidth={1.8} />
            <Path d="M-7 -5 L7 -5 Q7 7 2 7 L-2 7 Q-7 7 -7 -5 Z" fill="#FFFDF8" />
        </G>
    );
}

/** Words as a line. A drawing never pretends to be somebody's text. */
function Words({ x, y, width, strong }: Readonly<{ x: number; y: number; width: number; strong?: boolean }>) {
    return <Rect x={x} y={y} width={width} height={strong ? 6 : 2.6} rx={strong ? 2 : 1.3} fill={strong ? P.ink : P.soft} />;
}

function Head() {
    return <><Rect x={9} y={8} width={22} height={3.6} rx={1.8} fill={P.ink} />
        {[112, 126, 140].map((x) => <Rect key={x} x={x} y={8.6} width={10} height={2.4} rx={1.2} fill={P.soft} />)}</>;
}

function Tile({ x, y, size, fill, children }: Readonly<{ x: number; y: number; size: number; fill: string; children: React.ReactNode }>) {
    return <><Rect x={x} y={y} width={size} height={size} rx={3} fill={fill} />{children}</>;
}

const ARTS: Record<MiniPageArt, () => React.ReactNode> = {
    form: () => (<>
        <Words x={42} y={25} width={76} strong />
        {[39, 53, 67].map((y) => <Rect key={y} x={42} y={y} width={76} height={9.5} rx={2} fill={P.field} stroke={P.line} strokeWidth={0.8} />)}
        <Rect x={42} y={84} width={30} height={10} rx={2.5} fill={P.ink} />
    </>),
    shelf: () => (<>
        <Words x={9} y={27} width={52} strong /><Words x={9} y={36} width={40} strong />
        <Words x={9} y={49} width={48} /><Words x={9} y={55} width={36} />
        <Rect x={9} y={66} width={54} height={9} rx={2} fill={P.field} stroke={P.line} strokeWidth={0.8} />
        <Rect x={9} y={79} width={26} height={9} rx={2.5} fill={P.ink} />
        <Tile x={80} y={24} size={33} fill={P.clay}><Cup x={95.5} y={41} /></Tile>
        <Tile x={117} y={24} size={33} fill={P.honey}><Pot x={133.5} y={41} /></Tile>
        <Tile x={80} y={61} size={33} fill={P.sage}><Pot x={96.5} y={78} /></Tile>
        <Tile x={117} y={61} size={33} fill={P.apricot}><Cup x={132.5} y={78} /></Tile>
    </>),
    letter: () => (<>
        <Words x={9} y={32} width={50} strong /><Words x={9} y={41} width={34} strong />
        <Words x={9} y={54} width={46} /><Words x={9} y={60} width={40} />
        <Rect x={9} y={71} width={28} height={9} rx={2.5} fill={P.ink} />
        <Rect x={92} y={27} width={46} height={44} rx={2} fill="#FFFDF8" transform="rotate(5 115 49)" />
        <Tile x={98} y={41} size={15} fill={P.honey}><Pot x={105.5} y={48.5} scale={0.5} /></Tile>
        <Tile x={116} y={42.5} size={15} fill={P.clay}><Cup x={122.5} y={50} scale={0.55} /></Tile>
        <Path d="M80 58 L115 80 L150 58 L150 101 L80 101 Z" fill={P.apricot} />
        <Path d="M80 101 L109 76 M150 101 L121 76" stroke="#C98C5F" strokeWidth={1} fill="none" />
    </>),
    basket: () => (<>
        <Words x={9} y={23} width={40} strong />
        <Tile x={9} y={36} size={20} fill={P.sage}><Pot x={19.5} y={46} scale={0.65} /></Tile>
        <Words x={35} y={41} width={34} /><Words x={35} y={47} width={20} />
        <Tile x={9} y={61} size={20} fill={P.apricot}><Cup x={18.5} y={71} scale={0.8} /></Tile>
        <Words x={35} y={66} width={26} /><Words x={35} y={72} width={18} />
        <Rect x={98} y={22} width={52} height={66} rx={3} fill={P.field} stroke={P.line} strokeWidth={0.8} />
        <Words x={104} y={29} width={30} />
        <Rect x={104} y={37} width={40} height={3} rx={1.5} fill="#6E8B5E" />
        <Words x={104} y={48} width={16} /><Words x={134} y={48} width={10} /><Words x={104} y={55} width={20} /><Words x={136} y={55} width={8} />
        <Rect x={104} y={71} width={40} height={10} rx={2.5} fill={P.ink} />
    </>),
    checkout: () => (<>
        <Words x={9} y={23} width={46} strong />
        {[36, 51, 66].map((y, index) => <React.Fragment key={y}>
            <Rect x={9} y={y} width={78} height={11} rx={2.5} fill={P.field} stroke={P.line} strokeWidth={0.8} />
            <Circle cx={16} cy={y + 5.5} r={2.6} fill={index === 2 ? P.line : '#6E8B5E'} /><Words x={23} y={y + 4.2} width={[40, 50, 30][index]!} />
        </React.Fragment>)}
        <Rect x={9} y={83} width={78} height={12} rx={3} fill={P.ink} />
        <Rect x={98} y={22} width={52} height={73} rx={3} fill={P.field} stroke={P.line} strokeWidth={0.8} />
        <Tile x={104} y={29} size={13} fill={P.honey}><Pot x={110.5} y={35.5} scale={0.42} /></Tile>
        <Tile x={104} y={46} size={13} fill={P.clay}><Cup x={110} y={52.5} scale={0.5} /></Tile>
        <Words x={122} y={34} width={20} /><Words x={122} y={51} width={16} /><Words x={104} y={83} width={12} /><Words x={132} y={83} width={12} />
    </>),
};

/** A small drawn web page: enough to be recognised as one, without words anybody could read as real. */
export const MiniPage = React.memo(function MiniPage({ art, width }: Readonly<{ art: MiniPageArt; width: number }>) {
    return (
        <Svg width={width} height={width * 0.66} viewBox="0 0 160 105.6">
            <Rect x={0} y={0} width={160} height={106} fill={art === 'letter' ? P.sheet : P.page} />
            <Head />
            {ARTS[art]()}
        </Svg>
    );
});
