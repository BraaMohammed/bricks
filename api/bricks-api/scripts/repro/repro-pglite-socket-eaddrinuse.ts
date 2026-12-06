import assert from 'node:assert/strict';

function injectMock(
  specifier: string,
  mockExports: Record<string, unknown>,
): void {
  const filename = require.resolve(specifier) as string;
  const MockModule = require('node:module') as {
    new (id: string): { exports: unknown; loaded: boolean; filename: string };
  };
  const mockModule = new MockModule(filename);
  mockModule.exports = mockExports;
  mockModule.loaded = true;
  mockModule.filename = filename;
  (require.cache as Record<string, unknown>)[filename] = mockModule;
}

injectMock('../../lib/db/client.ts', {
  getDbClient: async () => ({ pglite: {}, db: {} }),
});

async function main(): Promise<void> {
  const { startLocalPgliteSocket } = await import(
    '../../lib/deep-research/storage'
  );
  const socketModule = await import('@electric-sql/pglite-socket');
  const PGLiteSocketServer = socketModule.PGLiteSocketServer as unknown as {
    prototype: { start: () => Promise<void> };
  };
  const originalStart = PGLiteSocketServer.prototype.start;

  try {
    PGLiteSocketServer.prototype.start = async () => {
      const error = new Error('listen EADDRINUSE: address already in use');
      (error as { code?: string }).code = 'EADDRINUSE';
      throw error;
    };

    await assert.rejects(
      () => startLocalPgliteSocket(),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.match(message, /Port 5432/);
        assert.match(message, /PGLITE_SOCKET_PORT/);
        return true;
      },
    );

    console.log('PASS: EADDRINUSE now fails loudly naming the port');
  } finally {
    PGLiteSocketServer.prototype.start = originalStart;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
