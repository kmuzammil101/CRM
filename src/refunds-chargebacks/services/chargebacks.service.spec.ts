import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ChargebacksService } from './chargebacks.service';
import { ChargebackStatus } from '../schemas/dispute.constants';

/**
 * Focused unit tests for delete behaviour: deleting a chargeback whose deduction
 * was already applied must REVERT that deduction (put the money back) before
 * soft-deleting, so revenue/leaderboards/snapshots reflect the deletion.
 */
describe('ChargebacksService.remove', () => {
  const DEDUCTION = {
    repA: { toString: () => 'a'.repeat(24) },
    repAAmountUsd: 100,
    repB: null,
    repBAmountUsd: 0,
  };

  function build() {
    const chargebacksRepository = {
      findByIdActive: jest.fn(),
      softDelete: jest.fn().mockResolvedValue({}),
    } as any;
    const support = {} as any;
    const deduction = { revert: jest.fn().mockResolvedValue(undefined) } as any;
    const notifications = { notifyUsers: jest.fn().mockResolvedValue(undefined) } as any;
    const service = new ChargebacksService(
      chargebacksRepository,
      support,
      deduction,
      notifications,
    );
    return { service, chargebacksRepository, deduction, notifications };
  }

  it('reverts the deduction before deleting when money was already pulled', async () => {
    const b = build();
    b.chargebacksRepository.findByIdActive.mockResolvedValue({
      _id: 'x',
      status: ChargebackStatus.SUBMITTED,
      deduction: DEDUCTION,
      deductionReverted: false,
    });

    await b.service.remove('id1');

    expect(b.deduction.revert).toHaveBeenCalledWith(DEDUCTION);
    expect(b.notifications.notifyUsers).toHaveBeenCalled(); // rep notified of restore
    expect(b.chargebacksRepository.softDelete).toHaveBeenCalledWith('id1');
  });

  it('does NOT revert when there is no deduction', async () => {
    const b = build();
    b.chargebacksRepository.findByIdActive.mockResolvedValue({
      _id: 'x',
      status: ChargebackStatus.INITIATED,
      deduction: null,
    });

    await b.service.remove('id2');

    expect(b.deduction.revert).not.toHaveBeenCalled();
    expect(b.chargebacksRepository.softDelete).toHaveBeenCalledWith('id2');
  });

  it('does NOT revert twice if the deduction was already reverted', async () => {
    const b = build();
    b.chargebacksRepository.findByIdActive.mockResolvedValue({
      _id: 'x',
      status: ChargebackStatus.SUBMITTED,
      deduction: DEDUCTION,
      deductionReverted: true,
    });

    await b.service.remove('id3');

    expect(b.deduction.revert).not.toHaveBeenCalled();
    expect(b.chargebacksRepository.softDelete).toHaveBeenCalledWith('id3');
  });

  it('blocks deleting a SETTLED chargeback (never reverts)', async () => {
    const b = build();
    b.chargebacksRepository.findByIdActive.mockResolvedValue({
      _id: 'x',
      status: ChargebackStatus.SETTLED,
      deduction: DEDUCTION,
    });

    await expect(b.service.remove('id4')).rejects.toThrow(BadRequestException);
    expect(b.deduction.revert).not.toHaveBeenCalled();
    expect(b.chargebacksRepository.softDelete).not.toHaveBeenCalled();
  });

  it('throws NotFound when the chargeback does not exist', async () => {
    const b = build();
    b.chargebacksRepository.findByIdActive.mockResolvedValue(null);
    await expect(b.service.remove('id5')).rejects.toThrow(NotFoundException);
  });
});
