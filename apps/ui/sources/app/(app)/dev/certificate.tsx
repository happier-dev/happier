import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { CertificateSpecimen, type CertificateSpecimenScene } from '@/components/dev/homeSignIn/CertificateSpecimen';

const SCENES: readonly CertificateSpecimenScene[] = ['new', 'on', 'restart', 'locked'];

/** Dev-only: the Certificate sign-in platform. `?scene=new|on|restart|locked&viewer=edit|view`. */
export default function CertificateDevScreen() {
    const params = useLocalSearchParams<{ viewer?: string; scene?: string }>();
    const scene = SCENES.find((candidate) => candidate === params.scene) ?? 'new';
    return <CertificateSpecimen viewer={params.viewer === 'view' ? 'view' : 'edit'} scene={scene} />;
}
