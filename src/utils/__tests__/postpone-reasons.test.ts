import { describe, it, expect } from 'vitest';
import { getPostponeReason, isScheduleEvidence } from '../watering/postponeReasons';

describe('getPostponeReason', () => {
  it('uses the stored reason', () => {
    expect(getPostponeReason({ postpone_reason: 'away', notes: 'POSTPONEMENT: Rain expected' })).toBe('away');
  });

  it('reads old rain-delay postponements from their notes', () => {
    expect(getPostponeReason({ postpone_reason: null, notes: 'POSTPONEMENT: Rain expected' })).toBe('rain');
  });

  it('reads other old postponements as the soil still being moist, as they always were', () => {
    expect(
      getPostponeReason({ postpone_reason: null, notes: "POSTPONEMENT: Watering postponed - plant didn't need water yet" })
    ).toBe('not_needed');
    expect(getPostponeReason({ notes: 'POSTPONEMENT: Postponed by household member' })).toBe('not_needed');
  });

  it('ignores an unknown stored value', () => {
    expect(getPostponeReason({ postpone_reason: 'vacation', notes: null })).toBe('not_needed');
  });
});

describe('isScheduleEvidence', () => {
  it('is only true for the soil still being moist', () => {
    expect(isScheduleEvidence('not_needed')).toBe(true);
    for (const reason of ['away', 'forgot', 'plant_issue', 'rain'] as const) {
      expect(isScheduleEvidence(reason)).toBe(false);
    }
  });
});
