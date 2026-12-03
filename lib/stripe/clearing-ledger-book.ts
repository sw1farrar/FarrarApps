/**
 * Pure helpers for at-most-once Stripe clearing income booking.
 */

export function shouldBookClearingIncome(lockedTransactionId: string | null | undefined) {
  return !lockedTransactionId;
}

/**
 * After inserting a candidate income row, only one apply may link it on the payment row.
 */
export function resolveIncomeClaimOutcome(input: {
  insertedTransactionId: string;
  claimWon: boolean;
  peerTransactionId: string | null | undefined;
}): { transactionId: string; discardInserted: boolean } {
  if (input.claimWon) {
    return {
      transactionId: input.insertedTransactionId,
      discardInserted: false,
    };
  }
  if (input.peerTransactionId) {
    return {
      transactionId: input.peerTransactionId,
      discardInserted: true,
    };
  }
  return {
    transactionId: input.insertedTransactionId,
    discardInserted: false,
  };
}

export type ClearingSimState = {
  paymentTransactionId: string | null;
  incomeIds: string[];
};

/**
 * Models two applies after the fix: re-read payment row before insert; claim is conditional.
 */
export function simulateConcurrentClearingApplies(
  firstStaleRead: string | null,
  secondStaleRead: string | null
): ClearingSimState {
  const state: ClearingSimState = {
    paymentTransactionId: null,
    incomeIds: [],
  };

  const runApply = (staleRead: string | null, label: string) => {
    const lockedTxId = state.paymentTransactionId ?? staleRead;
    if (!shouldBookClearingIncome(lockedTxId)) {
      return lockedTxId;
    }

    const insertedId = `income_${label}`;
    state.incomeIds.push(insertedId);

    const claimWon = state.paymentTransactionId == null;
    const outcome = resolveIncomeClaimOutcome({
      insertedTransactionId: insertedId,
      claimWon,
      peerTransactionId: state.paymentTransactionId,
    });

    if (outcome.discardInserted) {
      state.incomeIds = state.incomeIds.filter((id) => id !== insertedId);
    }
    state.paymentTransactionId = outcome.transactionId;
    return outcome.transactionId;
  };

  runApply(firstStaleRead, "webhook");
  runApply(secondStaleRead, "success_page");
  return state;
}