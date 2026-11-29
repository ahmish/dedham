import { timingSafeEqual } from 'node:crypto'
import env from '#start/env'

/**
 * The secret path segment that stands in for organiser sign-in in the
 * prototype. Used by the MCP endpoint and the agent console.
 * False when MCP_SECRET is unset, which disables both.
 */
export function mcpSecretMatches(given: string): boolean {
  const expected = env.get('MCP_SECRET')?.release()
  if (!expected) return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
