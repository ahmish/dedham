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
 * Agent console: a hidden page, behind the same secret, that plays the
 * organiser's assistant and calls create_meetup to make a demo meetup.
 */
router.get('/agent/:secret', [controllers.AgentConsole, 'show']).as('agent_console.show')
router.post('/agent/:secret', [controllers.AgentConsole, 'run']).as('agent_console.run')

/**
 * The shared meetup page: one link per meetup, for every attendee.
 */
router
  .group(() => {
    router.get('/', [controllers.Meetups, 'show']).as('show')
    router.post('/me', [controllers.Meetups, 'claim']).as('claim')
    router.post('/me/forget', [controllers.Meetups, 'forget']).as('forget')
    router.post('/start', [controllers.Meetups, 'setStartingPoint']).as('start')
    router.post('/propose', [controllers.Meetups, 'propose']).as('propose')
    router.get('/places', [controllers.Meetups, 'suggestPlaces']).as('places')
    router.get('/places/here', [controllers.Meetups, 'placeHere']).as('place_here')
    router.get('/venues', [controllers.Meetups, 'suggestVenues']).as('venues')
    router.get('/status', [controllers.Meetups, 'status']).as('status')
    router.get('/state', [controllers.Meetups, 'state']).as('state')
    router.post('/vote', [controllers.Meetups, 'vote']).as('vote')
    router.post('/rsvp', [controllers.Meetups, 'rsvp']).as('rsvp')
    router.post('/choose', [controllers.Meetups, 'choose']).as('choose')
    router.post('/confirm', [controllers.Meetups, 'confirm']).as('confirm')
    router.post('/time', [controllers.Meetups, 'changeTime']).as('change_time')
    router.post('/cancel', [controllers.Meetups, 'cancel']).as('cancel')
  })
  .prefix('/m/:token')
  .as('meetups')
