/*
|--------------------------------------------------------------------------
| Routes file
|--------------------------------------------------------------------------
|
| The routes file is used for defining the HTTP routes.
|
*/

import { controllers } from '#generated/controllers'
import router from '@adonisjs/core/services/router'

router.on('/').render('pages/home').as('home')

/**
 * Liveness check for the hosting platform. Must stay dependency-free
 * (no database or provider calls) so it reflects only whether the
 * process is serving requests.
 */
router.get('/health', () => ({ status: 'ok' })).as('health')

/**
 * MCP endpoint for the organiser's assistant. The secret in the path is
 * the prototype's stand-in for sign-in (Claude app custom connectors
 * take a URL, not a fixed token).
 */
router.any('/mcp/:secret', [controllers.Mcp, 'handle']).as('mcp')

/**
 * The shared meetup page: one link per meetup, for every attendee.
 */
router.get('/m/:token', [controllers.Meetups, 'show']).as('meetups.show')
