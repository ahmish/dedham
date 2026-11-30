import env from '#start/env'

/**
 * Dedham's MCP server, for the "MCP Install" button on the landing page
 * (https://install.apicommons.org): one button with the install steps for
 * whichever assistant the visitor uses.
 *
 * Base64url-encoded, as the button's `config` attribute takes it. An
 * inline config is read in the button's own shape (name, description,
 * remote { type, url }), not as a registry server.json.
 */
export function mcpInstallConfig(): string {
  const server = {
    name: 'dedham',
    description: 'Plan an in-person meetup and find a place that is fair for everyone.',
    remote: { type: 'http', url: `${env.get('APP_URL')}/mcp` },
  }
  return Buffer.from(JSON.stringify(server)).toString('base64url')
}
