import { timingSafeEqual } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import env from '#start/env'
import { buildMcpServer } from '#mcp/server'

function secretMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Streamable HTTP MCP endpoint in stateless mode: a fresh server and
 * transport per request, nothing kept in memory between calls.
 */
export default class McpController {
  async handle({ request, response, params }: HttpContext) {
    const secret = env.get('MCP_SECRET')?.release()
    if (!secret || !secretMatches(String(params.secret), secret)) {
      return response.notFound()
    }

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
