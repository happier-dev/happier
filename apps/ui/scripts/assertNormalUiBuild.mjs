if (process.env.EXPO_PUBLIC_HAPPIER_DEMO_BUILD !== undefined) {
    throw new Error('EXPO_PUBLIC_HAPPIER_DEMO_BUILD must be unset for a normal UI release.');
}
