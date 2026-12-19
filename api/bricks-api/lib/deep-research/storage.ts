/**
 * storage.ts
 *
 * Mastra storage for the AI Deep Researcher.
 *
 * Mastra's Postgres adapter needs a TCP connection string, so locally we expose
 * the in-process PGlite instance over TCP with `@electric-sql/pglite-socket` and
 * point `@mastra/pg` at it. In production, `DATABASE_URL` (Supabase) is used
 * directly. Either way the same Postgres adapter, schema and migrations apply.
 * `DATABASE_URL` covers Mastra storage only: Deep Research Run data (runs,
 * messages, records) always persists to the local PGlite instance via lib/db.
 * See docs/adr/0001-agent-orchestration-server-side-mastra.md and
 * docs/adr/0002-local-postgres-pglite-drizzle.md.
 */

import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PostgresStore } from '@mastra/pg';
import type { MastraStorage } from '@mastra/core/storage';
import { getDbClient } from '../db/client';

const LOCAL_SOCKET_HOST = '127.0.0.1';
const localSocketPort = (): number =>
  parsePgliteSocketPort(process.env.PGLITE_SOCKET_PORT);
const localSocketUser = (): string =>
  process.env.PGLITE_SOCKET_USER ?? 'postgres';
const localSocketPassword = (): string =>
  process.env.PGLITE_SOCKET_PASSWORD ?? 'postgres';
const localSocketDatabase = (): string =>
  process.env.PGLITE_SOCKET_DATABASE ?? 'postgres';

export function parsePgliteSocketPort(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed === '') return 5432;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid PGLITE_SOCKET_PORT: expected a decimal integer from 1 to 65535, got "${raw}"`,
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(
      `Invalid PGLITE_SOCKET_PORT: expected a decimal integer from 1 to 65535, got "${raw}"`,
    );
  }
  return parsed;
}

let localSocket: PGLiteSocketServer | undefined;

/**
 * Survives Next.js dev HMR: Turbopack resets module state on hot reload, so a
 * module-scoped `let` forgets the running socket while it is still listening,
 * and the next Deep Research Run hits EADDRINUSE against itself. The global
 * singleton mirrors the PGlite client singleton in lib/db/client.ts.
 */
const globalForSocket = globalThis as unknown as {
  __bricksPgliteSocket?: PGLiteSocketServer;
};

function isEaddrinuse(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'EADDRINUSE';
}

/** Returns the production connection string, if one is configured. */
export function remoteDatabaseUrl(): string | undefined {
  const url = process.env.DATABASE_URL?.trim();
  return url ? url : undefined;
}

function localConnectionString(): string {
  const conn =
    localSocket?.getServerConn() ??
    `${LOCAL_SOCKET_HOST}:${localSocketPort()}`;
  return `postgresql://${localSocketUser()}:${localSocketPassword()}@${conn}/${localSocketDatabase()}`;
}

/**
 * Exposes the shared PGlite instance over TCP (idempotent). Returns the
 * connection string Mastra should use.
 */
export async function startLocalPgliteSocket(): Promise<string> {
  localSocket = globalForSocket.__bricksPgliteSocket;
  if (localSocket) return localConnectionString();

  const { pglite } = await getDbClient();
  const port = localSocketPort();
  const server = new PGLiteSocketServer({
    db: pglite,
    host: LOCAL_SOCKET_HOST,
    port,
    maxConnections: 5,
  });

  try {
    await server.start();
  } catch (error) {
    if (isEaddrinuse(error)) {
      throw new Error(
        `Port ${port} is already in use — set PGLITE_SOCKET_PORT to a free port.`,
      );
    }
    throw new Error(
      `Failed to start the PGlite socket bridge on port ${port} — set PGLITE_SOCKET_PORT to a free port. (${
        error instanceof Error ? error.message : String(error)
      })`,
    );
  }

  localSocket = server;
  globalForSocket.__bricksPgliteSocket = server;
  return localConnectionString();
}

/**
 * Builds the Mastra storage adapter: Supabase when `DATABASE_URL` is set,
 * otherwise the local PGlite socket.
 */
export async function createDeepResearchStorage(): Promise<MastraStorage> {
  const remote = remoteDatabaseUrl();
  if (remote) {
    return new PostgresStore({
      id: 'deep-research-storage',
      connectionString: remote,
    });
  }

  const connectionString = await startLocalPgliteSocket();
  return new PostgresStore({
    id: 'deep-research-storage',
    connectionString,
  });
}

/** Stops the local TCP bridge, if running. Used by scripts to exit cleanly. */
export async function stopLocalPgliteSocket(): Promise<void> {
  const socket = localSocket ?? globalForSocket.__bricksPgliteSocket;
  if (!socket) return;
  await socket.stop();
  if (localSocket === socket) localSocket = undefined;
  delete globalForSocket.__bricksPgliteSocket;
}
