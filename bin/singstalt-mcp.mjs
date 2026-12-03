#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { serverConfig } from '../server/config.js';
import { ensureServer } from '../server/daemon.js';

try {
  const config = serverConfig();
  await ensureServer(config);

  const transport = new StdioServerTransport();
  const connected = new AbortController();
  const url = config.origin + '/mcp';
  let protocolVersion;
  process.stdin.once('end', () => {
    connected.abort();
    void transport.close();
  });
  transport.onerror = error => console.error(error.message);
  transport.onmessage = async message => {
    const hasId = 'id' in message && 'method' in message;
    try {
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
      if (protocolVersion) headers['MCP-Protocol-Version'] = protocolVersion;
      const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(message), signal: connected.signal });
      if (response.status === 202 || response.status === 204) return;
      const reply = await response.json().catch(() => null);
      if (reply?.jsonrpc !== '2.0') throw new Error('싱스탈트 HTTP 응답 ' + response.status + ' (' + url + ')');
      if (message.method === 'initialize' && reply.result?.protocolVersion) protocolVersion = reply.result.protocolVersion;
      await transport.send(reply);
    } catch (error) {
      if (connected.signal.aborted) return;
      if (!hasId) {
        console.error(error.message);
        return;
      }
      await transport.send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: error.message } });
    }
  };
  await transport.start();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
