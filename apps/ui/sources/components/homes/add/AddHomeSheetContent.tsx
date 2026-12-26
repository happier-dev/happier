import * as React from 'react';

import type { CustomModalInjectedProps } from '@/modal/types';

import type { AddHomePath } from './addHomeFlowModel';
import { HomeAddForm } from './HomeAddForm';

export type AddHomeSheetProps = CustomModalInjectedProps & Readonly<{
    initialPath?: AddHomePath;
    initialAddress?: string;
    returnToOpener?: boolean;
}>;

/** The Add a Home sheet's content: the one Add a Home form, in its flow layout. */
export function AddHomeSheetContent(props: AddHomeSheetProps) {
    return <HomeAddForm layout="flow" testID="add-home-sheet" setChrome={props.setChrome}
        initialPath={props.initialPath} initialAddress={props.initialAddress} returnToOpener={props.returnToOpener} onClose={props.onClose} />;
}
