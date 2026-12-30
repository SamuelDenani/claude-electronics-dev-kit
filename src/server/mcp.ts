import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { TOOLS, type Engine } from '../core/index.js';

const INSTRUCTIONS = `A shared 3D bench with a replica of the user's electronics board. The user sees every call happen live and edits the same bench by hand.
Read get_workspace first. When the user says "this" or "here", read get_selection. The bench holds one project; the user can switch it at any time, so check which one is open before you edit after a pause. Prefer showing over telling: point_at a pin while you explain it, with a short message in the user's language.
Pins that are not "verified" were never checked on the real board. Say so, and ask the user to read the printed label before plugging anything in.
Leave what is worth keeping as a note with add_note (why a pin can or cannot take something, what to check), citing every pin, hole and part as [A0](board1.A0) so the user can click it.
Run check_circuit before telling the user to power anything. A clean result only means no known mistake was found.
get_live says what a real board bound with bind_device reports. An output there was commanded, not measured, and an old reading is old: say both.
start_sim runs the firmware on the bench's own parts, with set_input and step_sim. It is a simulation: say so, and do not take it for the real board.
start_replay gives a recorded day to a firmware and says where its outputs differ from what the board commanded. Only proven stretches count, and the recorded world does not react to the new decisions: say both. Recordings show the routine of the user's home, so keep them out of files, repositories and messages.`;

/** The registry, spoken in MCP. There is no bench logic here on purpose. */
function createMcpServer(engine: Engine, before: () => Promise<void>): McpServer {
  const server = new McpServer({ name: 'electronics', version: '0.1.0' }, { instructions: INSTRUCTIONS });
  for (const tool of TOOLS) {
    if (!tool.audience.includes('agent')) continue;
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input.shape,
        annotations: { readOnlyHint: tool.readOnly, destructiveHint: ['clear_workspace', 'remove_part', 'restore_version'].includes(tool.name), openWorldHint: false },
      },
      async (input: unknown) => {
        try {
          // Asking what is selected is no reason to open a tab: a new one has nothing selected.
          if (tool.name !== 'get_selection') await before();
          const { summary, data, image } = await engine.call(tool.name, input, 'agent');
          return {
            content: [
              ...(image ? [{ type: 'image' as const, data: image.data, mimeType: image.mimeType }] : []),
              { type: 'text' as const, text: data === undefined ? summary : JSON.stringify(data, null, 1) },
            ],
          };
        } catch (error) {
          return { isError: true, content: [{ type: 'text' as const, text: (error as Error).message }] };
        }
      },
    );
  }
  return server;
}

/** Stateless: each request gets its own short-lived server over the one engine. */
export async function handleMcp(engine: Engine, req: IncomingMessage, res: ServerResponse, before: () => Promise<void>): Promise<void> {
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' }).end();
    return;
  }
  const server = createMcpServer(engine, before);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res);
}
