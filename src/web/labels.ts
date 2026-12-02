import type { ApartmentFloor, ElevatorAnswer } from '../shared/pricing';
import type { ShoppingDateFlag } from '../shared/types';

export const FLOOR_LABELS: Record<ApartmentFloor, string> = {
  '0': 'Ground floor (street level)',
  '1': '1st floor',
  '2': '2nd floor',
  '3': '3rd floor',
  '4': '4th floor',
  '5': '5th floor',
  '6': '6th floor',
  '7': '7th floor',
  '8': '8th floor',
  '9': '9th floor',
  '10+': '10th floor or higher',
  other: 'Basement / other',
};

export const ELEVATOR_LABELS: Record<ElevatorAnswer, string> = { yes: 'Yes', no: 'No', unsure: 'Not sure' };

export const DATE_FLAG_LABELS: Record<ShoppingDateFlag, string> = {
  FLEXIBLE: 'Client is flexible',
  NEEDS_RESCHEDULE: 'Needs rescheduling',
};
