/**
 * Shared abort/deadline signal classification tests.
 *
 * Ensures the single Deep Research signals module keeps wall-clock aborts,
 * client stops, coverage fallback reasons, and default messages aligned.
 */

import assert from 'node:assert/strict';
import {
  CLIENT_ABORT_MESSAGE,
  STOPPED_BEFORE_COVERAGE_REASON,
  WALL_CLOCK_BEFORE_COVERAGE_REASON,
  WALL_CLOCK_CAP_MESSAGE,
  WallClockTimeoutError,
  combinedSignal,
  coverageInterruptionReason,
  interruptionErrorMessage,
  isStoppedAbort,
  isWallClockAbort,
} from '../lib/deep-research/signals';

function abortedWith(reason?: unknown): AbortSignal {
  const controller = new AbortController();
  if (reason === undefined) controller.abort();
  else controller.abort(reason);
  return controller.signal;
}

async function main(): Promise<void> {
  assert.equal(
    WALL_CLOCK_CAP_MESSAGE,
    'Deep Research Run wall-clock cap reached',
  );
  assert.equal(
    CLIENT_ABORT_MESSAGE,
    'Deep Research Run stopped by the client',
  );
  const timeoutError = new WallClockTimeoutError();
  assert.equal(timeoutError.name, 'WallClockTimeoutError');
  assert.equal(timeoutError.message, WALL_CLOCK_CAP_MESSAGE);
  assert.equal(WALL_CLOCK_BEFORE_COVERAGE_REASON, 'The wall-clock cap was reached before a coverage review.');
  assert.equal(
    STOPPED_BEFORE_COVERAGE_REASON,
    'The Deep Research Run was stopped before a coverage review.',
  );

  // Unaborted / undefined signals are neither wall-clock nor stopped.
  assert.equal(isWallClockAbort(undefined), false);
  assert.equal(isStoppedAbort(undefined), false);
  assert.equal(isWallClockAbort(new AbortController().signal), false);
  assert.equal(isStoppedAbort(new AbortController().signal), false);

  // Wall-clock timeout class and canonical plain Error are classified identically.
  for (const reason of [
    new WallClockTimeoutError(),
    new Error(WALL_CLOCK_CAP_MESSAGE),
    new Error(`wrapped: ${WALL_CLOCK_CAP_MESSAGE}`),
  ]) {
    const signal = abortedWith(reason);
    assert.equal(isWallClockAbort(signal), true);
    assert.equal(isStoppedAbort(signal), false);
    assert.equal(interruptionErrorMessage(signal), WALL_CLOCK_CAP_MESSAGE);
    assert.equal(
      coverageInterruptionReason(signal),
      WALL_CLOCK_BEFORE_COVERAGE_REASON,
    );
  }

  // Client stop reasons (default DOMException or explicit Error) classify as stopped.
  for (const reason of [undefined, new Error('user clicked stop'), new Error(CLIENT_ABORT_MESSAGE)]) {
    const signal = abortedWith(reason);
    assert.equal(isWallClockAbort(signal), false);
    assert.equal(isStoppedAbort(signal), true);
    assert.equal(interruptionErrorMessage(signal), CLIENT_ABORT_MESSAGE);
    assert.equal(
      coverageInterruptionReason(signal),
      STOPPED_BEFORE_COVERAGE_REASON,
    );
  }

  // combinedSignal timeout uses the canonical WallClockTimeoutError classification.
  {
    const combined = combinedSignal(Date.now() + 30);
    try {
      assert.equal(combined.signal.aborted, false);
      await new Promise((resolve) => setTimeout(resolve, 80));
      assert.equal(combined.signal.aborted, true);
      assert.equal(isWallClockAbort(combined.signal), true);
      assert.equal(isStoppedAbort(combined.signal), false);
      assert.equal(
        interruptionErrorMessage(combined.signal),
        WALL_CLOCK_CAP_MESSAGE,
      );
      assert.equal(
        coverageInterruptionReason(combined.signal),
        WALL_CLOCK_BEFORE_COVERAGE_REASON,
      );
    } finally {
      combined.cleanup();
    }
  }

  // Parent abort propagates as a stopped/abort result, never labeled wall-clock.
  {
    const parent = new AbortController();
    const combined = combinedSignal(Date.now() + 60_000, parent.signal);
    try {
      parent.abort(new Error('client disconnected'));
      assert.equal(combined.signal.aborted, true);
      assert.equal(isWallClockAbort(combined.signal), false);
      assert.equal(isStoppedAbort(combined.signal), true);
      assert.equal(
        interruptionErrorMessage(combined.signal),
        CLIENT_ABORT_MESSAGE,
      );
      assert.equal(
        coverageInterruptionReason(combined.signal),
        STOPPED_BEFORE_COVERAGE_REASON,
      );
    } finally {
      combined.cleanup();
    }
  }

  // Pre-aborted parent propagates before the deadline timer can fire.
  {
    const parent = new AbortController();
    parent.abort(new Error('already stopped'));
    const combined = combinedSignal(Date.now() + 60_000, parent.signal);
    try {
      assert.equal(combined.signal.aborted, true);
      assert.equal(isWallClockAbort(combined.signal), false);
      assert.equal(isStoppedAbort(combined.signal), true);
      assert.equal(
        interruptionErrorMessage(combined.signal),
        CLIENT_ABORT_MESSAGE,
      );
    } finally {
      combined.cleanup();
    }
  }

  console.log('deep-research signals tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
