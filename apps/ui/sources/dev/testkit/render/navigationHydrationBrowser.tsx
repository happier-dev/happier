import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { ExpoRoot } from 'expo-router/build/ExpoRoot';
import Stack from 'expo-router/build/layouts/StackClient';
import { useNavigation, type NavigationProp, type ParamListBase } from 'expo-router/build/react-navigation/native/index';

let navigation: NavigationProp<ParamListBase> | undefined;
const ChildAdmission = React.createContext(false);
let setChildAdmission: React.Dispatch<React.SetStateAction<boolean>>;

function Editor() { return <div data-testid="hydration-editor" />; }
function AppScreen() {
    navigation = useNavigation();
    return React.useContext(ChildAdmission)
        ? <Stack screenOptions={{ headerShown: false }} />
        : <div data-testid="hydration-pending" />;
}
const routes = new Map<string, () => React.ReactElement>([
    ['./_layout.tsx', () => <Stack screenOptions={{ headerShown: false }} />],
    ['./app/_layout.tsx', AppScreen],
    ['./app/editor.tsx', Editor],
]);
// Metro's generated context is the input boundary; keep the SDK's real route
// parser and lazy layout lifecycle without the Node-only testing-library loader.
const context = Object.assign((id: string) => {
    const component = routes.get(id);
    if (!component) throw new Error(`Unknown hydration fixture route: ${id}`);
    return { default: component };
}, { keys: () => [...routes.keys()], resolve: (id: string) => id, id: 'hydration-fixture' });

function HydrationJourney() {
    const [admitted, setAdmitted] = React.useState(false);
    setChildAdmission = setAdmitted;
    return <ChildAdmission.Provider value={admitted}>
        <ExpoRoot context={context} location={new URL('/app/editor?id=saved', window.location.origin)} />
    </ChildAdmission.Provider>;
}

export const navigationHydrationBrowser = {
    mount: () => createRoot(document.getElementById('root')!).render(<HydrationJourney />),
    isReady: () => navigation !== undefined,
    readState: () => {
        if (!navigation) throw new Error('Hydration fixture root has not mounted');
        return navigation.getState();
    },
    admitChild: () => setChildAdmission(true),
    removeChild: () => setChildAdmission(false),
};
