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

let stopCalls = 0;
class FakeSocketServer {
  async start(): Promise<void> {}
  async stop(): Promise<void> {
    stopCalls += 1;
  }
  getServerConn(): string {
    return '127.0.0.1:5555';
  }
}

injectMock('@electric-sql/pglite-socket', {
  PGLiteSocketServer: FakeSocketServer,
});

injectMock('../../lib/db/client.ts', {
  getDbClient: async () => ({ pglite: {}, db: {} }),
});

async function main() {
  const storage = await import('../../lib/deep-research/storage');
  const globalScope = globalThis as unknown as {
    __bricksPgliteSocket?: FakeSocketServer;
  };
  // Simulate HMR: module-local state is reset/undefined, but the global
  // singleton still references the running socket server.
  const globalServer = new FakeSocketServer();
  globalScope.__bricksPgliteSocket = globalServer;

  await storage.stopLocalPgliteSocket();
  assert.equal(stopCalls, 1, 'stopLocalPgliteSocket must stop the global socket even after HMR');
  assert.equal(
    globalScope.__bricksPgliteSocket,
    undefined,
    'stopLocalPgliteSocket must clear the global PGlite socket reference',
  );

  await storage.startLocalPgliteSocket();
  await storage.stopLocalPgliteSocket();
  assert.equal(stopCalls, 2, 'normal start/stop must stop the module-local and global socket');
  assert.equal(globalScope.__bricksPgliteSocket, undefined);

  console.log('PASS: stopLocalPgliteSocket clears both module-local and global socket state');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
