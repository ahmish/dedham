/*
|--------------------------------------------------------------------------
| Environment variables service
|--------------------------------------------------------------------------
|
| The `Env.create` method creates an instance of the Env service. The
| service validates the environment variables and also cast values
| to JavaScript data types.
|
*/

import { Env } from '@adonisjs/core/env'

export default await Env.create(new URL('../', import.meta.url), {
  // Node
  NODE_ENV: Env.schema.enum(['development', 'production', 'test'] as const),
  PORT: Env.schema.number(),
  HOST: Env.schema.string({ format: 'host' }),
  LOG_LEVEL: Env.schema.string(),

  // App
  APP_KEY: Env.schema.secret(),
  APP_URL: Env.schema.string({ format: 'url', tld: false }),

  // Session
  SESSION_DRIVER: Env.schema.enum(['cookie', 'memory', 'database'] as const),

  // Database
  DATABASE_URL: Env.schema.string(),

  // MCP: secret path segment for the organiser's assistant (/mcp/<secret>).
  // Unset disables the endpoint.
  MCP_SECRET: Env.schema.secret.optional(),

  // Maps: Google when a key is set, otherwise a fake with a few demo towns.
  GEO_PROVIDER: Env.schema.enum.optional(['google', 'fake'] as const),
  GOOGLE_MAPS_API_KEY: Env.schema.secret.optional(),
  // A separate browser key for the map on the meetup page (Maps Embed API,
  // free). It is visible in the page, so it must allow only the Maps Embed
  // API and only this site's address. Unset: no map.
  GOOGLE_MAPS_EMBED_KEY: Env.schema.string.optional(),
})
