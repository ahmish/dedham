import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import Meetup from '#models/meetup'

const consoleUrl = '/agent/test-mcp-secret'

const demoForm = {
  intent: 'lunch',
  title: '',
  organiser_name: 'Ahmed Abdalla',
  invitees: 'Sara Khan\nDev Patel\n',
  timezone: 'America/New_York',
  time_mode: 'window',
  start: '',
  window_earliest: '2026-12-01T12:00',
  window_latest: '2026-12-01T14:00',
  origin_address: 'North Attleboro',
}

test.group('Agent console', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('is hidden behind the MCP secret', async ({ client }) => {
    const response = await client.get('/agent/wrong-secret')
    response.assertStatus(404)
  })

  test('shows a form pre-filled with a demo meetup', async ({ client }) => {
    const response = await client.get(consoleUrl)
    response.assertStatus(200)
    response.assertTextIncludes('Agent console')
    response.assertTextIncludes('Sara Khan')
    response.assertTextIncludes('Generate meetup')
  })

  test('creates a meetup through create_meetup and links to it', async ({ client, assert }) => {
    const response = await client.post(consoleUrl).form(demoForm).withCsrfToken()

    response.assertStatus(200)
    const meetup = await Meetup.query().preload('attendees').firstOrFail()
    assert.equal(meetup.title, 'Lunch with Ahmed, Sara and Dev')
    assert.deepEqual(
      meetup.attendees.map((a) => [a.fullName, a.state]),
      [
        ['Ahmed Abdalla', 'responded'],
        ['Sara Khan', 'invited'],
        ['Dev Patel', 'invited'],
      ]
    )
    response.assertTextIncludes(`/m/${meetup.linkToken}`)
    response.assertTextIncludes('Lunch with Ahmed, Sara and Dev is set up for Tue 1 Dec')
    // Shows what the agent sent: times converted to ISO with the zone's offset.
    response.assertTextIncludes('2026-12-01T12:00:00.000-05:00')
  })

  test('sends an agreed start time and leaves out a blank starting point', async ({
    client,
    assert,
  }) => {
    await client
      .post(consoleUrl)
      .form({ ...demoForm, time_mode: 'start', start: '2026-12-01T16:00', origin_address: '' })
      .withCsrfToken()

    const meetup = await Meetup.query().preload('attendees').firstOrFail()
    assert.equal(meetup.startAt?.toISO(), '2026-12-01T21:00:00.000+00:00')
    assert.equal(meetup.attendees[0].state, 'invited')
  })

  test('shows the tool error when the agent sends something invalid', async ({
    client,
    assert,
  }) => {
    const response = await client
      .post(consoleUrl)
      .form({ ...demoForm, origin_address: 'Atlantis' })
      .withCsrfToken()

    response.assertStatus(200)
    response.assertTextIncludes('invalid_input')
    assert.equal(
      await Meetup.query()
        .count('* as total')
        .first()
        .then((r) => r?.$extras.total),
      0
    )
  })
})
