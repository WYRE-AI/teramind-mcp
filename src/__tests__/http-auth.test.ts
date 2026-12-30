import { createHmac } from 'node:crypto';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startHttpServer } from '../http.js';

const secret = 'test-http-signing-key-7fd5913a40c2';
let server: Server | undefined;

beforeEach(() => {
  vi.stubEnv('MCP_HTTP_PORT', '0');
  vi.stubEnv('MCP_HTTP_HOST', '127.0.0.1');
  vi.stubEnv('AUTH_MODE', undefined);
  vi.stubEnv('CONDUIT_S2S_SECRET', secret);
  vi.stubEnv('MCP_ALLOW_INSECURE_DEV', undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  if (server) {
    const listener = server;
    server = undefined;
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  }
});

async function listen() {
  server = await startHttpServer();
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
  expect(address.address).toBe('127.0.0.1');
  return `http://127.0.0.1:${address.port}`;
}

function listTools(base: string, key?: string) {
  const headers = new Headers({
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  });
  if (key) {
    const message = `t=${Math.floor(Date.now() / 1000)}`;
    const signature = createHmac('sha256', key).update(message).digest('hex');
    headers.set('X-Gateway-S2S', `${message},v1=${signature}`);
  }
  return fetch(`${base}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
}

describe('HTTP startup', () => {
  it.each([undefined, '', '   '])('refuses an empty secret (%j)', async (value) => {
    vi.stubEnv('CONDUIT_S2S_SECRET', value);
    await expect(listen()).rejects.toThrow(/CONDUIT_S2S_SECRET is empty/);
  });

  it.each([undefined, '1'])('rejects placeholders with dev flag %j', async (flag) => {
    vi.stubEnv('MCP_ALLOW_INSECURE_DEV', flag);
    vi.stubEnv('CONDUIT_S2S_SECRET', '  ChangeMe  ');
    await expect(listen()).rejects.toThrow(/CONDUIT_S2S_SECRET is a known placeholder/);
  });

  it.each([undefined, '1'])('rejects 31 characters after trimming with dev flag %j', async (flag) => {
    vi.stubEnv('MCP_ALLOW_INSECURE_DEV', flag);
    vi.stubEnv('CONDUIT_S2S_SECRET', `  ${'a'.repeat(31)}  `);
    await expect(listen()).rejects.toThrow(/^CONDUIT_S2S_SECRET must be at least 32 characters after trimming\.$/);
  });

  it('starts with a 32-character secret', async () => {
    const key = 'a'.repeat(32);
    vi.stubEnv('CONDUIT_S2S_SECRET', key);
    expect((await listTools(await listen(), key)).status).toBe(200);
  });

  it('rejects an unknown auth mode', async () => {
    vi.stubEnv('AUTH_MODE', 'gatway');
    await expect(listen()).rejects.toThrow(/Invalid AUTH_MODE.*env.*gateway/);
  });

  it('allows unsigned requests only on loopback in local development', async () => {
    vi.stubEnv('MCP_ALLOW_INSECURE_DEV', '1');
    vi.stubEnv('CONDUIT_S2S_SECRET', '');
    vi.stubEnv('MCP_HTTP_HOST', '0.0.0.0');
    expect((await listTools(await listen())).status).toBe(200);
  });
});

describe('HTTP signing', () => {
  it.each([undefined, '', 'env', 'gateway'])('checks signatures with AUTH_MODE=%j', async (mode) => {
    vi.stubEnv('AUTH_MODE', mode);
    vi.stubEnv('MCP_ALLOW_INSECURE_DEV', '1');
    const base = await listen();
    const health = await fetch(`${base}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ mode: mode === 'gateway' ? 'gateway' : 'standalone' });
    expect((await listTools(base)).status).toBe(401);
    expect((await listTools(base, 'wrong-key-'.repeat(4))).status).toBe(401);
    const response = await listTools(base, secret);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: { tools: expect.any(Array) } });
  });
});
