import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import testUtils from '@adonisjs/core/services/test_utils'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import env from '#start/env'
import Attendee from '#models/attendee'
import Meetup from '#models/meetup'
import VenueCandidate from '#models/venue_candidate'
import { createMeetup } from '#services/meetup_service'
import { FakeGeoProvider } from '#services/geo/fake_geo_provider'
import { GeoUnavailableError } from '#services/geo/types'

/**
 * Slice 3: the last starting point brings a proposed place. Maps calls go
 * to the fake provider (GEO_PROVIDER=fake in .env.test), whose venues and
 * travel times are made up but always the same.
 */

async function demoMeetup() {
  return createMeetup({
    intent: 'coffee',
    organiserName: 'Ahmed Abdalla',
    invitees: [{ fullName: 'Sara Khan' }, { fullName: 'Dev Patel' }],
    organiserStartingPoint: {
      place: { lat: 41.9837, lng: -71.3495, label: 'North Attleboro, MA' },
    },
    time: {
      timezone: 'America/New_York',
      window: { earliest: '2037-12-01T14:00:00-05:00', latest: '2037-12-01T17:00:00-05:00' },
    },
  })
}

const person = (meetup: Meetup, fullName: string) =>
  meetup.attendees.find((attendee) => attendee.fullName === fullName)!
const cookieFor = (meetup: Meetup) => `me_${meetup.id}`

async function claimedAs(attendeeId: string) {
  const attendee = await Attendee.findOrFail(attendeeId)
  if (!attendee.claimToken) {
    attendee.claimToken = `test-token-${attendee.id}`
    attendee.claimedAt = DateTime.now()
    await attendee.save()
  }
  return `${attendee.id}.${attendee.claimToken}`
}

type Http = ApiClient

/** As that person's device: say where they're coming from. */
async function respond(client: Http, meetup: Meetup, fullName: string, placeId: string) {
  return client
    .post(`/m/${meetup.linkToken}/start`)
    .form({ place_id: placeId })
    .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, fullName).id))
    .withCsrfToken()
    .redirects(0)
}

async function pageAs(client: Http, meetup: Meetup, fullName?: string) {
  const request = client.get(`/m/${meetup.linkToken}`)
  if (fullName) {
    request.withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, fullName).id))
  }
  return request
}

/** The page's text with HTML entities turned back into characters. */
const textOf = (response: { text(): string }) =>
  response
    .text()
    .replaceAll('&#39;', "'")
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')

async function countCandidates(meetup: Meetup) {
  const found = await candidates(meetup)
  return found.length
}

const candidates = (meetup: Meetup) =>
  VenueCandidate.query().where('meetup_id', meetup.id).orderBy('rank')

test.group('Proposing a place', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('nothing is proposed while someone is still to respond', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    await respond(client, meetup, 'Sara Khan', 'fake-kendall-square')

    assert.lengthOf(await candidates(meetup), 0)
    const page = await pageAs(client, meetup)
    page.assertTextIncludes('Waiting for Dev.')
    assert.notInclude(page.text(), 'Proposed place')
  })

  test('the last starting point keeps every reachable place found, fairest first', async ({
    client,
    assert,
  }) => {
    const meetup = await demoMeetup()
    await respond(client, meetup, 'Sara Khan', 'fake-kendall-square')
    await respond(client, meetup, 'Dev Patel', 'fake-providence')

    const saved = await candidates(meetup)
    // Up to 10: the pick and the places "Something else" chooses from.
    assert.isAbove(saved.length, 2)
    assert.isAtMost(saved.length, 10)
    assert.deepEqual(
      saved.map((c) => c.rank),
      saved.map((_, i) => i + 1)
    )
    const longest = saved.map((c) => c.longestMinutes())
    assert.deepEqual(
      longest,
      [...longest].sort((a, b) => a - b)
    )
    // The pick is selected, with the provider's details kept.
    const fresh = await Meetup.findOrFail(meetup.id)
    assert.equal(fresh.selectedCandidateId, saved[0].id)
    assert.equal(saved[0].venueDetails().kind, 'Café')
    assert.sameMembers(
      Object.keys(saved[0].travelMinutes),
      meetup.attendees.map((a) => a.id)
    )
  })

  test('each person sees the place, the time and only their own trip', async ({
    client,
    assert,
  }) => {
    const meetup = await demoMeetup()
    await respond(client, meetup, 'Sara Khan', 'fake-kendall-square')
    await respond(client, meetup, 'Dev Patel', 'fake-providence')
    const [venue] = await candidates(meetup)
    const rough = (fullName: string) =>
      Math.max(5, Math.round(venue.minutesFor(person(meetup, fullName).id)! / 5) * 5)

    const dev = await pageAs(client, meetup, 'Dev Patel')
    dev.assertTextIncludes('Proposed place')
    dev.assertTextIncludes(venue.name.replace('&', '&amp;'))
    dev.assertTextIncludes('Tue 1 Dec, 2pm Eastern')
    dev.assertTextIncludes(`About ${rough('Dev Patel')} min for you by car`)

    const sara = await pageAs(client, meetup, 'Sara Khan')
    sara.assertTextIncludes(venue.name.replace('&', '&amp;'))
    sara.assertTextIncludes(`About ${rough('Sara Khan')} min for you by car`)
    assert.notEqual(rough('Sara Khan'), rough('Dev Patel'), 'their trips differ')
    assert.notInclude(sara.text(), `About ${rough('Dev Patel')} min`)

    const someone = await pageAs(client, meetup)
    someone.assertTextIncludes(venue.name.replace('&', '&amp;'))
    assert.notInclude(someone.text(), 'min for you')
  })

  test('the last person gets the proposal straight back in their swapped section', async ({
    client,
  }) => {
    const meetup = await demoMeetup()
    await respond(client, meetup, 'Sara Khan', 'fake-kendall-square')
    const response = await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ place_id: 'fake-providence' })
      .header('x-fragment', 'people')
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Dev Patel').id))
      .withCsrfToken()

    response.assertTextIncludes('Proposed place')
    response.assertTextIncludes('min for you by car')
  })

  test('a changed starting point brings a fresh proposal', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    await respond(client, meetup, 'Sara Khan', 'fake-kendall-square')
    await respond(client, meetup, 'Dev Patel', 'fake-providence')
    const before = await candidates(meetup)

    await respond(client, meetup, 'Dev Patel', 'fake-worcester')

    const after = await candidates(meetup)
    assert.isAbove(after.length, 2)
    assert.notDeepEqual(
      after.map((c) => c.placeId),
      before.map((c) => c.placeId)
    )
  })

  test('Not me takes the proposal away until everyone is in again', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    await respond(client, meetup, 'Sara Khan', 'fake-kendall-square')
    await respond(client, meetup, 'Dev Patel', 'fake-providence')

    await client
      .post(`/m/${meetup.linkToken}/me/forget`)
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Dev Patel').id))
      .withCsrfToken()
      .redirects(0)

    assert.lengthOf(await candidates(meetup), 0)
    const page = await pageAs(client, meetup)
    page.assertTextIncludes('Waiting for Dev.')
    assert.notInclude(page.text(), 'Proposed place')
  })
})

test.group('Proposing a place | when the maps provider fails', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  const realSearch = FakeGeoProvider.prototype.searchVenues
  group.each.teardown(() => {
    FakeGeoProvider.prototype.searchVenues = realSearch
  })

  test('the starting point is still saved, and the page offers to try again', async ({
    client,
    assert,
  }) => {
    const meetup = await demoMeetup()
    await respond(client, meetup, 'Sara Khan', 'fake-kendall-square')
    FakeGeoProvider.prototype.searchVenues = async () => {
      throw new GeoUnavailableError()
    }

    await respond(client, meetup, 'Dev Patel', 'fake-providence')

    const dev = await Attendee.findOrFail(person(meetup, 'Dev Patel').id)
    assert.equal(dev.originLabel, 'Providence, RI')
    assert.lengthOf(await candidates(meetup), 0)
    const page = await pageAs(client, meetup)
    assert.include(textOf(page), "the maps service didn't answer")
    page.assertTextIncludes('Try again')

    FakeGeoProvider.prototype.searchVenues = realSearch
    // Only someone in the meetup can ask to try again.
    await client
      .post(`/m/${meetup.linkToken}/propose`)
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Sara Khan').id))
      .withCsrfToken()
      .redirects(0)

    assert.isAbove(await countCandidates(meetup), 2)
    const page2 = await pageAs(client, meetup)
    page2.assertTextIncludes('Proposed place')
  })

  test('trying again before everyone is in proposes nothing', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    await client
      .post(`/m/${meetup.linkToken}/propose`)
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Sara Khan').id))
      .withCsrfToken()
      .redirects(0)
    assert.lengthOf(await candidates(meetup), 0)
  })
})

test.group('Proposing a place | when there is no place to propose', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  const realSearch = FakeGeoProvider.prototype.searchVenues
  group.each.teardown(() => {
    FakeGeoProvider.prototype.searchVenues = realSearch
  })

  /** Everyone is in, but the search finds no café anywhere near the middle. */
  async function nothingNearby(client: ApiClient) {
    const meetup = await demoMeetup()
    await respond(client, meetup, 'Sara Khan', 'fake-kendall-square')
    FakeGeoProvider.prototype.searchVenues = async () => []
    await respond(client, meetup, 'Dev Patel', 'fake-providence')
    FakeGeoProvider.prototype.searchVenues = realSearch
    return meetup
  }

  test('says why, and what to change, without offering to try again', async ({
    client,
    assert,
  }) => {
    const meetup = await nothingNearby(client)

    assert.lengthOf(await candidates(meetup), 0)
    const page = await pageAs(client, meetup, 'Sara Khan')
    assert.include(textOf(page), "there's no café near the middle of the group")
    page.assertTextIncludes('start from somewhere closer')
    page.assertTextIncludes("Change where you're coming from")
    assert.notInclude(page.text(), 'Try again')

    const someone = await pageAs(client, meetup)
    assert.notInclude(someone.text(), "Change where you're coming from")
  })

  test('changing a starting point looks again straight away', async ({ client, assert }) => {
    const meetup = await nothingNearby(client)

    await respond(client, meetup, 'Sara Khan', 'fake-somerville')

    assert.isAbove(await countCandidates(meetup), 2)
    const page = await pageAs(client, meetup, 'Sara Khan')
    page.assertTextIncludes('Proposed place')
    assert.notInclude(page.text(), 'near the middle of the group')
  })

  test("the organiser's assistant is told why and what to suggest", async ({ client, assert }) => {
    const meetup = await nothingNearby(client)
    const body = await getMeetup(meetup)
    assert.isNull(body.proposal)
    assert.equal(body.problem.code, 'none_found')
    assert.include(body.summary, "There's no café near the middle of the group")
    assert.include(body.summary, 'start from somewhere closer')
  })
})

test.group('Proposing a place | a venue preference', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  async function dinner(venuePreference: string) {
    return createMeetup({
      intent: 'dinner',
      venuePreference,
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }, { fullName: 'Dev Patel' }],
      organiserStartingPoint: {
        place: { lat: 41.9837, lng: -71.3495, label: 'North Attleboro, MA' },
      },
      time: { timezone: 'America/New_York', start: '2037-12-01T19:00:00-05:00' },
    })
  }

  test('only places matching it are compared, fairest first', async ({ client, assert }) => {
    const meetup = await dinner('Italian')
    await respond(client, meetup, 'Sara Khan', 'fake-kendall-square')
    await respond(client, meetup, 'Dev Patel', 'fake-providence')

    const found = await candidates(meetup)
    assert.isAbove(found.length, 0)
    for (const venue of found) {
      assert.equal(venue.venueDetails().kind, 'Italian restaurant')
      assert.isTrue(venue.matchesPreference)
    }
    const body = await getMeetup(meetup)
    assert.equal(body.meetup.venue_preference, 'Italian')
    assert.isTrue(body.proposal.matches_preference)
    assert.notInclude(body.summary, 'Nothing matching')
    const page = await pageAs(client, meetup, 'Sara Khan')
    page.assertTextIncludes('Looking for: Italian')
  })

  test('when nothing matching is fair for everyone, any place of the kind is proposed, and it says so', async ({
    client,
    assert,
  }) => {
    const meetup = await dinner('Ethiopian')
    await respond(client, meetup, 'Sara Khan', 'fake-kendall-square')
    await respond(client, meetup, 'Dev Patel', 'fake-providence')

    const found = await candidates(meetup)
    assert.isAbove(found.length, 0)
    assert.isFalse(found[0].matchesPreference)
    const body = await getMeetup(meetup)
    assert.isFalse(body.proposal.matches_preference)
    assert.include(
      body.summary,
      'Nothing matching "Ethiopian" was fair for everyone, so this is the fairest restaurant found.'
    )
    assert.include(
      textOf(await pageAs(client, meetup, 'Sara Khan')),
      'Nothing matching "Ethiopian"'
    )
  })

  test('without one, places carry no preference match', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    await respond(client, meetup, 'Sara Khan', 'fake-kendall-square')
    await respond(client, meetup, 'Dev Patel', 'fake-providence')
    const [venue] = await candidates(meetup)
    assert.isNull(venue.matchesPreference)
    const body = await getMeetup(meetup)
    assert.isNull(body.meetup.venue_preference)
    assert.isNull(body.proposal.matches_preference)
    const page = await pageAs(client, meetup, 'Sara Khan')
    assert.notInclude(page.text(), 'Looking for')
  })
})

async function getMeetup(meetup: Meetup) {
  const assistant = new Client({ name: 'test-assistant', version: '0.0.0' })
  const url = `http://${env.get('HOST')}:${env.get('PORT')}/mcp`
  await assistant.connect(new StreamableHTTPClientTransport(new URL(url)))
  const result = await assistant.callTool({
    name: 'get_meetup',
    arguments: { meetup_id: meetup.id },
  })
  await assistant.close()
  return JSON.parse((result.content as { text: string }[])[0].text)
}

test.group("Proposing a place | the organiser's assistant", (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test("get_meetup returns the proposal with only the organiser's own trip", async ({
    client,
    assert,
  }) => {
    const meetup = await demoMeetup()
    await respond(client, meetup, 'Sara Khan', 'fake-kendall-square')
    await respond(client, meetup, 'Dev Patel', 'fake-providence')
    const [venue] = await candidates(meetup)

    const body = await getMeetup(meetup)

    const ahmedMinutes = venue.minutesFor(person(meetup, 'Ahmed Abdalla').id)!
    assert.equal(body.meetup.phase, 'proposed')
    assert.equal(body.proposal.venue.name, venue.name)
    assert.equal(body.proposal.venue.address, venue.address)
    assert.equal(body.proposal.venue.kind, 'Café')
    assert.equal(body.proposal.time_label, 'Tue 1 Dec, 2pm Eastern')
    assert.equal(body.proposal.your_trip_minutes, Math.max(5, Math.round(ahmedMinutes / 5) * 5))
    assert.deepEqual(body.proposal.awaiting, ['Sara', 'Dev'])
    assert.include(body.summary, `Everyone's in. Proposed: ${venue.name}`)
    assert.include(body.summary, 'min for you by car')
    // Nobody else's trip goes to the assistant.
    assert.notInclude(JSON.stringify(body), 'travel_minutes')
    const saraMinutes = venue.minutesFor(person(meetup, 'Sara Khan').id)!
    assert.notInclude(JSON.stringify(body), `"${saraMinutes}"`)
  })
})
