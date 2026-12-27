// A small MCP server for the tests: started over stdio by Ava as a real server would be (npx …).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'echo', version: '1.0.0' });

server.registerTool(
  'repeter',
  { description: 'Répète le texte donné.', inputSchema: { texte: z.string() }, annotations: { readOnlyHint: true } },
  async ({ texte: text }) => ({ content: [{ type: 'text', text: `écho : ${text}` }] }),
);

server.registerTool('echouer', { description: 'Échoue toujours.', inputSchema: {} }, async () => ({
  content: [{ type: 'text', text: 'raté exprès' }],
  isError: true,
}));

await server.connect(new StdioServerTransport());
