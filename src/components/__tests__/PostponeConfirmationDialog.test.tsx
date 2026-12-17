import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PostponeConfirmationDialog } from '../PostponeConfirmationDialog';
import type { PostponeResult } from '@/utils/watering/postponeWatering';

const offer: PostponeResult = {
  postponed: true,
  scheduleOffer: { currentSchedule: 7, suggestedSchedule: 10, reasoning: ['The soil was still moist 2 times'] },
};

function renderDialog(props: Partial<React.ComponentProps<typeof PostponeConfirmationDialog>> = {}) {
  const onOpenChange = vi.fn();
  const onConfirm = vi.fn<(...args: unknown[]) => Promise<PostponeResult>>().mockResolvedValue({ postponed: true, scheduleOffer: null });
  render(
    <PostponeConfirmationDialog
      open
      onOpenChange={onOpenChange}
      onConfirm={onConfirm}
      plantName="Monstera"
      currentNextWatering="Dec 17"
      {...props}
    />
  );
  return { onOpenChange, onConfirm };
}

describe('PostponeConfirmationDialog', () => {
  it('postpones until tomorrow with the reason tapped, then closes', async () => {
    const { onConfirm, onOpenChange } = renderDialog();

    fireEvent.click(screen.getByTestId('postpone-reason-away'));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onConfirm).toHaveBeenCalledWith({ days: 1, reason: 'away' });
  });

  it('uses the chosen number of days', async () => {
    const { onConfirm } = renderDialog();

    fireEvent.click(screen.getByTestId('postpone-days-3'));
    fireEvent.click(screen.getByTestId('postpone-reason-not_needed'));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith({ days: 3, reason: 'not_needed' }));
  });

  it('offers a longer schedule when the postpone comes back with one, and applies it', async () => {
    const onAcceptScheduleOffer = vi.fn().mockResolvedValue(undefined);
    const { onOpenChange } = renderDialog({
      onConfirm: vi.fn().mockResolvedValue(offer),
      onAcceptScheduleOffer,
    });

    fireEvent.click(screen.getByTestId('postpone-reason-not_needed'));

    expect(await screen.findByTestId('schedule-offer-title')).toHaveTextContent('Monstera is lasting longer');
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('schedule-offer-accept'));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onAcceptScheduleOffer).toHaveBeenCalledWith(10);
  });

  it('keeps the schedule when the offer is declined', async () => {
    const onAcceptScheduleOffer = vi.fn();
    const { onOpenChange } = renderDialog({
      onConfirm: vi.fn().mockResolvedValue(offer),
      onAcceptScheduleOffer,
    });

    fireEvent.click(screen.getByTestId('postpone-reason-not_needed'));
    fireEvent.click(await screen.findByTestId('schedule-offer-decline'));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onAcceptScheduleOffer).not.toHaveBeenCalled();
  });

  it('skips the offer where the schedule cannot be changed', async () => {
    const { onOpenChange } = renderDialog({ onConfirm: vi.fn().mockResolvedValue(offer) });

    fireEvent.click(screen.getByTestId('postpone-reason-not_needed'));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(screen.queryByTestId('schedule-offer-title')).toBeNull();
  });
});
