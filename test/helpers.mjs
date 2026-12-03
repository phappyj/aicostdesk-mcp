/**
 * Minimal, dependency-free MCP stdio client used by the protocol test.
 * It speaks raw newline-delimited JSON-RPC 2.0 so the test does not rely on
 * the same SDK code path the server is built on.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BIN = path.join(HERE, '..', 'bin', 'aicostdesk-mcp.js');

export function startServer(env = {}) {
  const child = spawn(process.execPath, [BIN], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, AICOSTDESK_MCP_OFFLINE: '1', ...env }
  });

  let buffer = '';
  let nextId = 1;
  const pending = new Map();
  const stderr = [];
  const strayStdout = [];

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => stderr.push(chunk));

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        strayStdout.push(line);
        continue;
      }
      if (message.id !== undefined && pending.has(message.id)) {
        pending.get(message.id)(message);
        pending.delete(message.id);
      }
    }
  });

  function request(method, params, timeoutMs = 20000) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`timed out after ${timeoutMs}ms waiting for ${method}`));
      }, timeoutMs);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  function notify(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async function initialize(protocolVersion = '2025-06-18') {
    const response = await request('initialize', {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: 'aicostdesk-mcp-raw-test', version: '0.0.0' }
    });
    notify('notifications/initialized', {});
    return response;
  }

  async function callTool(name, args) {
    const response = await request('tools/call', { name, arguments: args });
    const text = (response.result?.content ?? [])
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
    return { response, text };
  }

  async function close() {
    child.stdin.end();
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 3000).unref();
    });
  }

  return { child, request, notify, initialize, callTool, close, stderr, strayStdout };
}
