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

interface InsertStatement {
  paramCount: number;
  rowCount: number;
}
const insertStatements: InsertStatement[] = [];
let transactionEntered = false;

injectMock('../../lib/db/client.ts', {
  getDbClient: async () => {
    const awaiting = <T>(value: T) => ({
      then: (onFulfilled: (v: T) => unknown) => Promise.resolve(onFulfilled(value)),
    });
    const tx: TxMock = {
      delete: () => ({ where: () => awaiting(undefined) }),
      insert: () => ({
        values: (rows: unknown[]) => {
          insertStatements.push({
            paramCount: rows.length * 2,
            rowCount: rows.length,
          });
          return awaiting(undefined);
        },
      }),
    };
    return {
      db: {
        transaction: async (fn: (tx: TxMock) => Promise<void>) => {
          transactionEntered = true;
          await fn(tx);
        },
      },
    };
  },
});

interface TxMock {
  delete: () => {
    where: () => { then: (onFulfilled: (v: undefined) => unknown) => Promise<unknown> };
  };
  insert: () => {
    values: (rows: unknown[]) => {
      then: (onFulfilled: (v: unknown) => unknown) => Promise<unknown>;
    };
  };
}

async function main() {
  const { replaceRunRecords } = await import('../../lib/deep-research/repository');

  const records = Array.from({ length: 1200 }, (_unused, index) => ({
    name: `Roaster ${index}`,
    website: `https://roaster-${index}.example.com`,
  }));

  await replaceRunRecords('repro-run', records);

  assert.ok(transactionEntered, 'the insert must run inside a transaction');
  assert.ok(insertStatements.length >= 1, 'inserts must have run');

  assert.ok(
    insertStatements.every((statement) => statement.paramCount <= 1000),
    `each INSERT must stay under Postgres's bind-parameter budget; got ${insertStatements
      .map((statement) => statement.paramCount)
      .join(', ')}`,
  );
  assert.equal(
    insertStatements.reduce((total, statement) => total + statement.rowCount, 0),
    1200,
    'all records must be inserted across the chunks',
  );

  console.log(
    `PASS: ${insertStatements.length} chunked INSERTs (${insertStatements
      .map((statement) => statement.paramCount)
      .join(', ')} params) inside one transaction`,
  );
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
