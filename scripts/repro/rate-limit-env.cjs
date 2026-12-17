const { createServer } = require('vite');

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`PASS: ${message}`);
  }
}

async function main() {
  const server = await createServer({
    server: { middlewareMode: true },
    logLevel: 'error',
  });
  try {
    const mod = await server.ssrLoadModule('/src/lib/utils/rateLimiter.ts');
    const read = mod.readOpenCodeGoRateLimit;

    assert(
      read({}).maxConcurrent === 10 && read({}).delayMs === 200,
      'empty env falls back to defaults (10 / 200)'
    );
    assert(
      read({ VITE_OPENCODE_GO_MAX_CONCURRENT: '0.5' }).maxConcurrent === 10,
      "'0.5' maxConcurrent falls back to default 10"
    );
    assert(
      read({ VITE_OPENCODE_GO_DELAY_MS: '' }).delayMs === 200,
      "'' delayMs falls back to default 200"
    );
    assert(
      read({ VITE_OPENCODE_GO_MAX_CONCURRENT: '3', VITE_OPENCODE_GO_DELAY_MS: '500' })
        .maxConcurrent === 3,
      "valid '3' maxConcurrent is used"
    );
    assert(
      read({ VITE_OPENCODE_GO_MAX_CONCURRENT: '3', VITE_OPENCODE_GO_DELAY_MS: '500' })
        .delayMs === 500,
      "valid '500' delayMs is used"
    );
    assert(
      read({ VITE_OPENCODE_GO_MAX_CONCURRENT: '3abc', VITE_OPENCODE_GO_DELAY_MS: '3.5' })
        .maxConcurrent === 10 &&
        read({ VITE_OPENCODE_GO_MAX_CONCURRENT: '3abc', VITE_OPENCODE_GO_DELAY_MS: '3.5' })
          .delayMs === 200,
      "strict integer parsing rejects '3abc' and '3.5'"
    );
    assert(
      read({ VITE_OPENCODE_GO_MAX_CONCURRENT: '123abc' }).maxConcurrent === 10 &&
        read({ VITE_OPENCODE_GO_DELAY_MS: '200ms' }).delayMs === 200,
      'trailing junk falls back to defaults'
    );

    const config = mod.getRateLimitConfig('opencode-go');
    assert(
      config.maxConcurrent === 10 && config.delayMs === 200,
      'getRateLimitConfig uses env-backed values with defaults'
    );
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
