import type { HttpContext } from '@adonisjs/core/http'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { buildMcpServer } from '#mcp/server'

/**
 * Streamable HTTP MCP endpoint in stateless mode: a fresh server and
 * transport per request, nothing kept in memory between calls. Open to
 * anyone for now: MCP authorization (OAuth) is the real gate, still to
 * come.
 */
export default class McpController {
  async handle({ request, response }: HttpContext) {
    // Stateless: no server-initiated streams (GET) or sessions to end (DELETE).
    if (request.method() !== 'POST') {
      return response.status(405).header('Allow', 'POST').send('Method Not Allowed')
    }

    const server = buildMcpServer()
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    response.response.on('close', () => {
      void transport.close()
      void server.close()
    })

    await server.connect(transport)
    await transport.handleRequest(request.request, response.response, request.body())
  }
}
