import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import { createMeetup } from '#services/meetup_service'

const baseUrl = `http://${env.get('HOST')}:${env.get('PORT')}`

test.group('Shared meetup page', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('shows the meetup and who has not responded, to anyone with the link', async ({
    assert,
  }) => {
    const meetup = await createMeetup({
      intent: 'coffee',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }, { fullName: 'Dev Patel' }],
      time: { timezone: 'America/New_York', start: '2026-12-01T16:00:00-05:00' },
    })

    const response = await fetch(`${baseUrl}/m/${meetup.linkToken}`)
    const html = await response.text()

    assert.equal(response.status, 200)
    assert.include(html, 'Coffee with Ahmed, Sara and Dev')
    assert.include(html, 'Tue 1 Dec, 4pm Eastern')
    for (const name of ['Ahmed Abdalla', 'Sara Khan', 'Dev Patel']) {
      assert.include(html, name)
    }
    assert.equal(html.split('t responded yet').length - 1, 3)
  })

  test('returns 404 for a link that does not exist', async ({ assert }) => {
    const response = await fetch(`${baseUrl}/m/not-a-real-token`)
    assert.equal(response.status, 404)
  })
})

test.group('Shared meetup page title', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('names the meetup in the browser tab', async ({ assert }) => {
    const meetup = await createMeetup({
      intent: 'coffee',
      organiserName: 'Ahmed',
      invitees: [{ fullName: 'Sara' }],
      time: { timezone: 'America/New_York', start: '2026-12-01T16:00:00-05:00' },
    })
    const html = await fetch(`${baseUrl}/m/${meetup.linkToken}`).then((r) => r.text())
    assert.include(html, '<title>Coffee with Ahmed and Sara · Meetup Agent</title>')
  })
})
