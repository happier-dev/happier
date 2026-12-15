import {
    usePetCompanionActivityModel,
    type PetCompanionActivityModel,
} from '@/components/pets/activity';
import { useMergedPetCompanionActivityModel } from '@/components/pets/external/useMergedPetCompanionActivityModel';

export type PetCompanionActivityState = PetCompanionActivityModel;

export function usePetCompanionActivityState(): PetCompanionActivityState {
    const managed = usePetCompanionActivityModel();
    return useMergedPetCompanionActivityModel(managed);
}
