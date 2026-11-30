import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import type { ApiClient } from '@japa/api-client'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import env from '#start/env'
import Attendee from '#models/attendee'
import Meetup from '#models/meetup'
import { createMeetup } from '#services/meetup_service'

/**
 * Slice 5: the plan holds until the meetup. The organiser's assistant
 * moves or cancels it (update_meetup), and after its time the page says it
 * has ended. Maps calls go to the fake provider.
 */

const cookieFor = (meetup: Meetup) => `me_${meetup.id}`
const person = (meetup: Meetup, fullName: string) =>
  meetup.attendees.find((attendee) => attendee.fullName === fullName)!

async function claimedAs(attendeeId: string) {
  const attendee = await Attendee.findOrFail(attendeeId)
  if (!attendee.claimToken) {
    attendee.claimToken = `test-token-${attendee.id}`
    attendee.claimedAt = DateTime.now()
    await attendee.save()
  }
  return `${attendee.id}.${attendee.claimToken}`
}

const textOf = (response: { text(): string }) =>
  response.text().replaceAll('&#39;', "'").replaceAll('&#x27;', "'").replaceAll('&amp;', '&')

/** Ahmed, Sara and Dev, everyone in, a place on offer; at `start` (default: next year). */
async function proposedMeetup(client: ApiClient, start = '2027-12-07T16:00:00-05:00') {
  const meetup = await createMeetup({
    intent: 'coffee',
    organiserName: 'Ahmed Abdalla',
    invitees: [{ fullName: 'Sara Khan' }, { fullName: 'Dev Patel' }],
    organiserStartingPoint: {
      place: { lat: 41.9837, lng: -71.3495, label: 'North Attleboro, MA' },
    },
    time: { timezone: 'America/New_York', start },
  })
  for (const [name, placeId] of [
    ['Sara Khan', 'fake-kendall-square'],
    ['Dev Patel', 'fake-providence'],
  ]) {
    await post(client, meetup, name, 'start', { place_id: placeId })
  }
  return meetup
}

async function post(
  client: ApiClient,
  meetup: Meetup,
  as: string,
  path: string,
  form: Record<string, string> = {}
) {
  return client
    .post(`/m/${meetup.linkToken}/${path}`)
    .form(form)
    .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, as).id))
    .withCsrfToken()
    .redirects(0)
}

async function stateAs(client: ApiClient, meetup: Meetup, as: string) {
  const response = await client
    .get(`/m/${meetup.linkToken}/state`)
    .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, as).id))
  return response.body()
}

async function pageAs(client: ApiClient, meetup: Meetup, as: string) {
  const response = await client
    .get(`/m/${meetup.linkToken}`)
    .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, as).id))
  return textOf(response)
}

async function callTool(name: string, args: Record<string, unknown>) {
  const assistant = new Client({ name: 'test-assistant', version: '0.0.0' })
  const url = `http://${env.get('HOST')}:${env.get('PORT')}/mcp/test-mcp-secret`
  await assistant.connect(new StreamableHTTPClientTransport(new URL(url)))
  const result = await assistant.callTool({ name, arguments: args })
  await assistant.close()
  return {
    isError: Boolean(result.isError),
    body: JSON.parse((result.content as { text: string }[])[0].text),
  }
}

const updateMeetup = (args: Record<string, unknown>) => callTool('update_meetup', args)
const deleteMeetup = (meetupId: string) => callTool('delete_meetup', { meetup_id: meetupId })

const at5pm = { timezone: 'America/New_York', start: '2027-12-07T17:00:00-05:00' }

test.group('The plan holds | moving it', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('a new time keeps the place and asks everyone to vote again', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await post(client, meetup, 'Sara Khan', 'vote', { vote: 'up' })
    await post(client, meetup, 'Dev Patel', 'vote', { vote: 'down', comment: 'Too early' })
    const before = await stateAs(client, meetup, 'Sara Khan')

    const { isError, body } = await updateMeetup({ meetup_id: meetup.id, time: at5pm })

    assert.isFalse(isError)
    assert.equal(body.meetup.time_label, 'Tue 7 Dec, 5pm Eastern')
    assert.equal(body.proposal.venue.candidate_id, before.proposal.venue.candidate_id)
    assert.include(body.summary, 'Moved to Tue 7 Dec, 5pm Eastern.')
    assert.include(body.summary, `vote on ${before.proposal.venue.name} again`)
    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(sara.meetup.phase, 'proposed')
    assert.isNull(sara.viewer.vote)
    assert.deepEqual(sara.proposal.votes, { up: 0, down: 0 })
    const dev = await Attendee.findOrFail(person(meetup, 'Dev Patel').id)
    assert.isNull(dev.voteComment)
    assert.include(await pageAs(client, meetup, 'Sara Khan'), 'Tue 7 Dec, 5pm Eastern')
  })

  test('a new time changes what open pages watch, so they show it', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const status = async () => {
      const response = await client.get(`/m/${meetup.linkToken}/status`)
      return response.body().fingerprint
    }
    const before = await status()
    await updateMeetup({ meetup_id: meetup.id, time: at5pm })
    assert.notEqual(await status(), before)
  })

  test('moving a confirmed meetup puts it back to agreeing', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await post(client, meetup, 'Ahmed Abdalla', 'confirm')

    await updateMeetup({ meetup_id: meetup.id, time: at5pm })

    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(sara.meetup.phase, 'proposed')
    assert.include(sara.actions, 'vote_up')
  })

  test('moving it before everyone is in only changes the time', async ({ assert }) => {
    const meetup = await createMeetup({
      intent: 'coffee',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }],
      time: { timezone: 'America/New_York', start: '2027-12-07T16:00:00-05:00' },
    })
    const { body } = await updateMeetup({ meetup_id: meetup.id, time: at5pm })
    assert.equal(body.meetup.phase, 'gathering')
    assert.equal(body.meetup.time_label, 'Tue 7 Dec, 5pm Eastern')
    assert.notInclude(body.summary, 'vote on')
  })

  test('needs at least one change', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const nothing = await updateMeetup({ meetup_id: meetup.id })
    assert.isTrue(nothing.isError)
    assert.equal(nothing.body.code, 'invalid_input')
  })

  test('moves and confirms in one call', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const { isError, body } = await updateMeetup({
      meetup_id: meetup.id,
      time: at5pm,
      confirmed: true,
    })
    assert.isFalse(isError)
    assert.equal(body.meetup.phase, 'confirmed')
    assert.equal(body.meetup.time_label, 'Tue 7 Dec, 5pm Eastern')
    assert.include(body.summary, 'Moved to Tue 7 Dec, 5pm Eastern.')
  })
})

test.group('The plan holds | cancelling', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('the page says it was cancelled and offers nothing more', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)

    const { body } = await deleteMeetup(meetup.id)

    assert.equal(body.meetup.phase, 'cancelled')
    assert.isNull(body.proposal)
    assert.include(body.summary, 'was cancelled')
    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(sara.meetup.phase, 'cancelled')
    assert.deepEqual(sara.actions, [])
    const page = await pageAs(client, meetup, 'Sara Khan')
    assert.include(page, 'This meetup was cancelled.')
    assert.notInclude(page, 'Thumbs up')

    // Votes are refused too.
    await post(client, meetup, 'Sara Khan', 'vote', { vote: 'up' })
    const saved = await Attendee.findOrFail(person(meetup, 'Sara Khan').id)
    assert.isNull(saved.vote)
  })

  test('a cancelled meetup cannot be updated or cancelled again', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await deleteMeetup(meetup.id)

    const moved = await updateMeetup({ meetup_id: meetup.id, time: at5pm })
    assert.isTrue(moved.isError)
    assert.equal(moved.body.code, 'cancelled')
    const again = await deleteMeetup(meetup.id)
    assert.isTrue(again.isError)
    assert.equal(again.body.code, 'cancelled')
  })
})

test.group('The plan holds | on the day and after', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('the proposed place is on an embedded map, and only the place', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const sara = await stateAs(client, meetup, 'Sara Khan')
    const { lat, lng } = sara.proposal.venue.location
    const page = await pageAs(client, meetup, 'Sara Khan')

    const src = page.match(/<iframe[^>]*src="([^"]+)"/)?.[1]
    assert.isDefined(src)
    const url = new URL(src!)
    assert.equal(url.origin + url.pathname, 'https://www.google.com/maps/embed/v1/place')
    assert.equal(url.searchParams.get('key'), 'test-embed-key')
    // The made-up place has no Google id, so the map shows its point.
    assert.equal(url.searchParams.get('q'), `${lat},${lng}`)
    assert.include(page, `title="Map of ${sara.proposal.venue.name}"`)
    // The map links to Google Maps itself, so there's no separate link.
    assert.notInclude(page, 'Open in Maps')
    // Nobody's starting point is in it.
    assert.notInclude(src!, '41.98')
    assert.notInclude(src!, '41.82')
  })

  test('no map before there is a place', async ({ client, assert }) => {
    const meetup = await createMeetup({
      intent: 'coffee',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }],
      time: { timezone: 'America/New_York', start: '2027-12-07T16:00:00-05:00' },
    })
    const page = await pageAs(client, meetup, 'Sara Khan')
    assert.notInclude(page, 'maps/embed')
  })

  test('the address opens in the maps app', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const sara = await stateAs(client, meetup, 'Sara Khan')
    const page = await pageAs(client, meetup, 'Sara Khan')
    assert.include(
      page,
      `<a href="${sara.proposal.venue.maps_url}" target="_blank" rel="noopener">${sara.proposal.venue.address}</a>`
    )
  })

  test('after its time, the page says it has ended and still shows where it was', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client, '2027-12-07T16:00:00-05:00')
    // It happened yesterday.
    const start = DateTime.now().minus({ days: 1 })
    await Meetup.query().where('id', meetup.id).update({ startAt: start.toJSDate() })

    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(sara.meetup.phase, 'ended')
    assert.deepEqual(sara.actions, [])
    assert.isNotNull(sara.proposal)
    assert.include(sara.summary, 'has ended. It was at')
    const page = await pageAs(client, meetup, 'Sara Khan')
    assert.include(page, 'This meetup has ended.')
    assert.include(page, 'Where it was')
    assert.notInclude(page, 'Thumbs up')

    const { isError, body } = await updateMeetup({ meetup_id: meetup.id, time: at5pm })
    assert.isTrue(isError)
    assert.equal(body.code, 'ended')
  })

  test('it is still on until two hours after it starts', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await Meetup.query()
      .where('id', meetup.id)
      .update({ startAt: DateTime.now().minus({ minutes: 90 }).toJSDate() })
    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(sara.meetup.phase, 'proposed')
  })
})

test.group('The plan holds | the organiser on the page', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('only the organiser gets "Change the plan", pre-filled with the current time', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const host = await pageAs(client, meetup, 'Ahmed Abdalla')
    assert.include(host, 'Change the plan')
    assert.include(host, 'value="2027-12-07T16:00"')
    assert.include(host, 'New time (America/New_York)')
    assert.notInclude(await pageAs(client, meetup, 'Sara Khan'), 'Change the plan')
  })

  test('a new agreed time keeps the place and asks everyone to vote again', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await post(client, meetup, 'Sara Khan', 'vote', { vote: 'up' })

    const response = await post(client, meetup, 'Ahmed Abdalla', 'time', {
      mode: 'start',
      start: '2027-12-07T17:00',
    })
    response.assertFlashMessage(
      'notice',
      'Moved to Tue 7 Dec, 5pm Eastern. Everyone can vote on the place again.'
    )
    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(sara.meetup.time_label, 'Tue 7 Dec, 5pm Eastern')
    assert.isNull(sara.viewer.vote)
  })

  test('a rough window works too, and a backwards one is refused', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const backwards = await post(client, meetup, 'Ahmed Abdalla', 'time', {
      mode: 'window',
      window_earliest: '2027-12-07T18:00',
      window_latest: '2027-12-07T17:00',
    })
    backwards.assertFlashMessage(
      'notice',
      'Pick when the window starts and ends, with the end after the start.'
    )

    await post(client, meetup, 'Ahmed Abdalla', 'time', {
      mode: 'window',
      window_earliest: '2027-12-07T17:00',
      window_latest: '2027-12-07T19:00',
    })
    const host = await stateAs(client, meetup, 'Ahmed Abdalla')
    assert.equal(host.meetup.time_label, 'Tue 7 Dec, between 5pm and 7pm Eastern')
  })

  test('cancelling from the page tells everyone, and the panel goes', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await post(client, meetup, 'Ahmed Abdalla', 'cancel')

    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(sara.meetup.phase, 'cancelled')
    const host = await pageAs(client, meetup, 'Ahmed Abdalla')
    assert.include(host, 'This meetup was cancelled.')
    assert.notInclude(host, 'Change the plan')
  })

  test('a guest can neither move nor cancel it', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const moved = await post(client, meetup, 'Sara Khan', 'time', {
      mode: 'start',
      start: '2027-12-07T17:00',
    })
    moved.assertStatus(403)
    const cancelled = await post(client, meetup, 'Sara Khan', 'cancel')
    cancelled.assertStatus(403)
    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(sara.meetup.phase, 'proposed')
  })
})

test.group('The plan holds | a venue preference given later', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  const venuesOf = async (meetup: Meetup) => {
    const loaded = await Meetup.query()
      .where('id', meetup.id)
      .preload('venueCandidates')
      .firstOrFail()
    return loaded.venueCandidates
  }

  test('looks for places again with it, and everyone votes on the new proposal', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await post(client, meetup, 'Ahmed Abdalla', 'confirm')

    // The made-up cafés with "Coffee" in their names match.
    const { isError, body } = await updateMeetup({
      meetup_id: meetup.id,
      venue_preference: 'Coffee',
    })

    assert.isFalse(isError)
    assert.equal(body.meetup.venue_preference, 'Coffee')
    assert.equal(body.meetup.phase, 'proposed', 'a confirmed meetup goes back to agreeing')
    assert.isTrue(body.proposal.matches_preference)
    assert.include(body.proposal.venue.name, 'Coffee')
    assert.include(body.summary, 'Looking for: Coffee.')
    for (const venue of await venuesOf(meetup)) assert.include(venue.name, 'Coffee')
  })

  test('null clears it and looks again for any place of the kind', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await updateMeetup({ meetup_id: meetup.id, venue_preference: 'Coffee' })

    const { body } = await updateMeetup({ meetup_id: meetup.id, venue_preference: null })
    assert.isNull(body.meetup.venue_preference)
    assert.isNull(body.proposal.matches_preference)
    assert.notInclude(body.summary, 'Looking for')
    const venues = await venuesOf(meetup)
    assert.isAbove(venues.length, 3)
  })

  test('the page says nothing without a preference, "Looking for" with one, and nothing once cleared', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const looking = async () => {
      const page = await pageAs(client, meetup, 'Sara Khan')
      return page.match(/Looking for[^<]*/)?.[0] ?? null
    }

    assert.isNull(await looking(), 'no preference: no message')

    await updateMeetup({ meetup_id: meetup.id, venue_preference: 'Coffee' })
    assert.equal(await looking(), 'Looking for: Coffee')

    await updateMeetup({ meetup_id: meetup.id, venue_preference: null })
    assert.isNull(await looking(), 'cleared: no message again')
  })

  test('before everyone is in, it is only kept for the search to come', async ({ assert }) => {
    const meetup = await createMeetup({
      intent: 'dinner',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }],
      time: { timezone: 'America/New_York', start: '2027-12-07T19:00:00-05:00' },
    })
    const { body } = await updateMeetup({ meetup_id: meetup.id, venue_preference: 'Italian' })
    assert.equal(body.meetup.phase, 'gathering')
    assert.equal(body.meetup.venue_preference, 'Italian')
  })

  test('cannot go with selected_candidate_id; can go with confirmed', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const [first] = await venuesOf(meetup)
    const both = await updateMeetup({
      meetup_id: meetup.id,
      venue_preference: 'Coffee',
      selected_candidate_id: first.id,
    })
    assert.isTrue(both.isError)
    assert.equal(both.body.code, 'invalid_input')

    const { body } = await updateMeetup({
      meetup_id: meetup.id,
      venue_preference: 'Coffee',
      confirmed: true,
    })
    assert.equal(body.meetup.phase, 'confirmed')
    assert.include(body.proposal.venue.name, 'Coffee')
  })
})
