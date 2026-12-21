import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';
import type { ComponentType } from 'react';

import type { HomeCertificatePasswordProps, HomeClientCertificateNative } from './types';

export const homeClientCertificateNative = requireOptionalNativeModule<HomeClientCertificateNative>('HappierHomeClientCertificate');

export const HomeClientCertificatePasswordInput: ComponentType<HomeCertificatePasswordProps> | null =
    Platform.OS === 'ios' && homeClientCertificateNative
        ? requireNativeViewManager<HomeCertificatePasswordProps>('HappierHomeClientCertificate')
        : null;
