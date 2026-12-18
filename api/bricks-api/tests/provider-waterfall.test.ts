import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  runProviderWaterfall,
  type RouteProvider,
} from '../lib/provider-tools/waterfall';
import { evaluateRouteAvailability } from '../lib/provider-tools/registry';

function provider<TInput, TResult>(
  name: string,
  configured: boolean,
  run: (input: TInput, env: Record<string, string | undefined>) => Promise<TResult>,
): RouteProvider<TInput, TResult> & { calls: number } {
  const p = {
    name,
    calls: 0,
    isConfigured: (_env: Record<string, string | undefined>) => configured,
    run: async (input: TInput, env: Record<string, string | undefined>) => {
      p.calls += 1;
      return run(input, env);
    },
  };
  return p;
}

describe('provider waterfall runner', () => {
  it('tries configured providers in order, skips unconfigured, and returns the first success', async () => {
    const order: string[] = [];
    const first = provider<string, string>('first', true, async () => {
      order.push('first');
      throw new Error('first failed');
    });
    const skipped = provider<string, string>('skipped', false, async () => {
      order.push('skipped');
      return 'skipped';
    });
    const second = provider<string, string>('second', true, async (input, env) => {
      order.push('second');
      assert.equal(input, 'input');
      assert.equal(env.TEST_ENV, 'yes');
      return 'second result';
    });
    const third = provider<string, string>('third', true, async () => {
      order.push('third');
      return 'third result';
    });

    const outcome = await runProviderWaterfall(
      [first, skipped, second, third],
      'input',
      { TEST_ENV: 'yes' },
    );

    assert.deepEqual(outcome, {
      kind: 'result',
      service: 'second',
      result: 'second result',
    });
    assert.deepEqual(order, ['first', 'second']);
    assert.equal(skipped.calls, 0);
    assert.equal(third.calls, 0);
  });

  it('cascades on thrown errors and reports all_failed with the last error message', async () => {
    const first = provider<string, string>('first', true, async () => {
      throw new Error('first failure');
    });
    const second = provider<string, string>('second', true, async () => {
      throw new Error('last failure');
    });

    const outcome = await runProviderWaterfall([first, second], 'input', {});

    assert.deepEqual(outcome, { kind: 'all_failed', lastError: 'last failure' });
    assert.equal(first.calls, 1);
    assert.equal(second.calls, 1);
  });

  it('reports no_providers when none are configured', async () => {
    const skipped = provider<string, string>('skipped', false, async () => 'never');

    const outcome = await runProviderWaterfall([skipped], 'input', {});

    assert.deepEqual(outcome, { kind: 'no_providers' });
    assert.equal(skipped.calls, 0);
  });

  it('supports an optional beforeAttempt hook using configured attempt indexes', async () => {
    const beforeAttempt: Array<{ providerName: string; attemptIndex: number }> = [];
    const first = provider<string, string>('first', true, async () => {
      throw new Error('nope');
    });
    const skipped = provider<string, string>('skipped', false, async () => 'never');
    const second = provider<string, string>('second', true, async () => 'ok');

    const outcome = await runProviderWaterfall(
      [skipped, first, second],
      'input',
      {},
      {
        beforeAttempt: async (info) => {
          beforeAttempt.push(info);
        },
      },
    );

    assert.equal(outcome.kind, 'result');
    assert.deepEqual(beforeAttempt, [
      { providerName: 'first', attemptIndex: 0 },
      { providerName: 'second', attemptIndex: 1 },
    ]);
  });
});

describe('route availability evaluation', () => {
  const configured = provider<unknown, unknown>('configured', true, async () => undefined);
  const missing = provider<unknown, unknown>('missing', false, async () => undefined);

  it('is disabled when the route flag is explicitly off even if a provider is configured', () => {
    for (const value of ['false', 'FALSE', '0', 'off', 'No', ' false ']) {
      const env = { FIND_EMAIL_ENABLED: value };
      assert.deepEqual(
        evaluateRouteAvailability('find-email', [configured], env),
        { available: false, reason: 'route_disabled' },
      );
    }
  });

  it('defaults the flag to enabled and reports no_providers_configured when none are configured', () => {
    assert.deepEqual(
      evaluateRouteAvailability('find-email', [missing], {}),
      { available: false, reason: 'no_providers_configured' },
    );
    assert.deepEqual(
      evaluateRouteAvailability('find-email', [], {}),
      { available: false, reason: 'no_providers_configured' },
    );
  });

  it('is available when the flag is enabled and at least one provider is configured', () => {
    for (const value of [undefined, 'true', '1', 'on', 'yes', '']) {
      const env: Record<string, string | undefined> = {};
      if (value !== undefined) env.FIND_EMAIL_ENABLED = value;
      assert.deepEqual(
        evaluateRouteAvailability('find-email', [missing, configured], env),
        { available: true },
      );
    }
  });
});
