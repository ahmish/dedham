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
import { mcpInstallConfig } from '#mcp/install'

router
  .get('/', ({ view }) => view.render('pages/home', { mcpInstallConfig: mcpInstallConfig() }))
  .as('home')

/**
 * Liveness check for the hosting platform. Must stay dependency-free
 * (no database or provider calls) so it reflects only whether the
 * process is serving requests.
 */
router.get('/health', () => ({ status: 'ok' })).as('health')

/**
 * MCP endpoint for the organiser's assistant. Open for now; MCP
 * authorization (OAuth) is the planned gate.
 */
router.any('/mcp', [controllers.Mcp, 'handle']).as('mcp')

/**
 * Tool explorer: calls each MCP tool by hand and shows the response.
 * Open like the MCP endpoint it exercises.
 */
router.get('/explorer', [controllers.AgentConsole, 'show']).as('agent_console.show')
router.post('/explorer', [controllers.AgentConsole, 'run']).as('agent_console.run')

/**
 * Create a meetup on the web, without an assistant. The browser that
 * creates it becomes the organiser.
 */
router.get('/create', [controllers.CreateMeetup, 'show']).as('create_meetup.show')
router.post('/create', [controllers.CreateMeetup, 'store']).as('create_meetup.store')

/**
 * The shared meetup page: one link per meetup, for every attendee.
 */
router
  .group(() => {
    router.get('/', [controllers.Meetups, 'show']).as('show')
    router.post('/me', [controllers.Meetups, 'claim']).as('claim')
    router.post('/me/forget', [controllers.Meetups, 'forget']).as('forget')
    // The organiser's private link, from their assistant (organiser_link).
    router.get('/organiser/:key', [controllers.Meetups, 'organiser']).as('organiser')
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
