import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import type { ApiClient } from '@japa/api-client'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import env from '#start/env'
import Attendee from '#models/attendee'
import Meetup from '#models/meetup'
import { createMeetup } from '#services/meetup_service'
import { FAIRNESS_SLACK_MINUTES } from '#services/agreement_service'

/**
 * Slice 4: agreeing on the place. Maps calls go to the fake provider, whose
 * places, trips and prices are made up but always the same.
 */

const cookieFor = (meetup: Meetup) => `me_${meetup.id}`
const person = (meetup: Meetup, fullName: string) =>
  meetup.attendees.find((attendee) => attendee.fullName === fullName)!

async function claimedAs(attendeeId: string) {
  const attendee = await Attendee.findOrFail(attendeeId)
  if (!attendee.claimToken) {
    attendee.claimToken = `test-token-${attendee.id}`
    await attendee.save()
  }
  return `${attendee.id}.${attendee.claimToken}`
}

/** A meetup with a proposal: Ahmed (organiser) from North Attleboro, Sara from Kendall, Dev from Providence. */
async function proposedMeetup(client: ApiClient) {
  const meetup = await createMeetup({
    intent: 'coffee',
    organiserName: 'Ahmed Abdalla',
    invitees: [{ fullName: 'Sara Khan' }, { fullName: 'Dev Patel' }],
    organiserStartingPoint: {
      place: { lat: 41.9837, lng: -71.3495, label: 'North Attleboro, MA' },
    },
    time: { timezone: 'America/New_York', start: '2026-12-01T16:00:00-05:00' },
  })
  for (const [name, placeId] of [
    ['Sara Khan', 'fake-kendall-square'],
    ['Dev Patel', 'fake-providence'],
  ]) {
    await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ place_id: placeId })
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, name).id))
      .withCsrfToken()
      .redirects(0)
  }
  return meetup
}

const fresh = (meetup: Meetup) =>
  Meetup.query()
    .where('id', meetup.id)
    .preload('attendees')
    .preload('venueCandidates')
    .firstOrFail()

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

async function statusOf(meetup: Meetup) {
  const loaded = await fresh(meetup)
  return loaded.status
}

async function selectedOf(meetup: Meetup) {
  const loaded = await fresh(meetup)
  return loaded.selectedCandidateId
}

async function responseOf(attendeeId: string) {
  const attendee = await Attendee.findOrFail(attendeeId)
  return attendee.response
}

const answer = (client: ApiClient, meetup: Meetup, as: string, response: string) =>
  post(client, meetup, as, 'respond', { response })

async function stateAs(client: ApiClient, meetup: Meetup, as?: string) {
  const request = client.get(`/m/${meetup.linkToken}/state`)
  if (as) request.withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, as).id))
  const response = await request
  return response.body()
}

const textOf = (response: { text(): string }) =>
  response.text().replaceAll('&#39;', "'").replaceAll('&#x27;', "'").replaceAll('&amp;', '&')

test.group('Agreeing | works for me', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('one guest accepting leaves it proposed, waiting for the other', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await answer(client, meetup, 'Sara Khan', 'accepted')

    const state = await stateAs(client, meetup, 'Dev Patel')
    assert.equal(state.meetup.phase, 'proposed')
    assert.deepEqual(state.proposal.awaiting, ['Dev'])
    assert.deepEqual(
      state.attendees.map((a: { first_name: string; response: string | null }) => [
        a.first_name,
        a.response,
      ]),
      [
        ['Ahmed', 'accepted'],
        ['Sara', 'accepted'],
        ['Dev', null],
      ]
    )
    const page = await client
      .get(`/m/${meetup.linkToken}`)
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Dev Patel').id))
    assert.include(textOf(page), 'Waiting for Dev to answer.')
    assert.include(textOf(page), 'Works for me')
  })

  test('both guests accepting confirms it (Decision 1), and answering stops', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await answer(client, meetup, 'Sara Khan', 'accepted')
    await answer(client, meetup, 'Dev Patel', 'accepted')

    assert.equal(await statusOf(meetup), 'confirmed')
    const state = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(state.meetup.phase, 'confirmed')
    assert.notInclude(state.actions, 'accept')
    assert.notInclude(state.actions, 'ask_closer')
    assert.notInclude(state.actions, 'change_starting_point')
    assert.include(state.summary, 'Confirmed:')

    const page = await client
      .get(`/m/${meetup.linkToken}`)
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Sara Khan').id))
    assert.include(textOf(page), 'Confirmed')
    assert.notInclude(textOf(page), 'Works for me')
  })

  test("a guest who can't make it doesn't hold up the others", async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await answer(client, meetup, 'Dev Patel', 'declined')
    assert.equal(await statusOf(meetup), 'planning')

    await answer(client, meetup, 'Sara Khan', 'accepted')
    assert.equal(await statusOf(meetup), 'confirmed')
  })

  test('only someone who has picked their name can answer', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const response = await client
      .post(`/m/${meetup.linkToken}/respond`)
      .form({ response: 'accepted' })
      .withCsrfToken()
    response.assertStatus(403)
    assert.isNull(await responseOf(person(meetup, 'Sara Khan').id))
  })

  test('a changed starting point brings a new proposal and clears the answers', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await answer(client, meetup, 'Sara Khan', 'accepted')

    await post(client, meetup, 'Dev Patel', 'start', { place_id: 'fake-pawtucket' })

    const state = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(state.meetup.phase, 'proposed')
    assert.isNull(state.viewer.response)
  })
})

test.group('Agreeing | something else', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('closer to me picks the place that most shortens my trip, within the fairness limit', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const before = await fresh(meetup)
    const dev = person(meetup, 'Dev Patel')
    const current = before.venueCandidates.find((c) => c.id === before.selectedCandidateId)!
    await answer(client, meetup, 'Sara Khan', 'accepted')

    const response = await post(client, meetup, 'Dev Patel', 'something-else', { want: 'closer' })
    response.assertFlashMessage(
      'notice',
      "Here's a place closer to you. Everyone has been asked again."
    )

    const after = await fresh(meetup)
    const next = after.venueCandidates.find((c) => c.id === after.selectedCandidateId)!
    assert.notEqual(next.id, current.id)
    assert.isBelow(next.minutesFor(dev.id)!, current.minutesFor(dev.id)!)
    assert.isAtMost(next.longestMinutes(), current.longestMinutes() + FAIRNESS_SLACK_MINUTES)
    // The closest of the places that qualify.
    const qualifying = after.venueCandidates.filter(
      (c) =>
        c.id !== current.id &&
        c.longestMinutes() <= current.longestMinutes() + FAIRNESS_SLACK_MINUTES
    )
    assert.equal(next.minutesFor(dev.id), Math.min(...qualifying.map((c) => c.minutesFor(dev.id)!)))

    // Everyone is asked again; Dev counts as accepting what he asked for.
    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.isNull(sara.viewer.response)
    assert.isFalse(sara.proposal.is_fairest)
    assert.include(sara.proposal.reason, 'still fair for the group')
    const devState = await stateAs(client, meetup, 'Dev Patel')
    assert.equal(devState.viewer.response, 'accepted')
  })

  test('when nothing closer stays fair, the place stays and the page says why', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const before = await fresh(meetup)
    const current = before.venueCandidates.find((c) => c.id === before.selectedCandidateId)!
    // Make every other place far too long a trip for someone.
    for (const candidate of before.venueCandidates.filter((c) => c.id !== current.id)) {
      const minutes = { ...(candidate.travelMinutes as Record<string, number>) }
      minutes[person(meetup, 'Sara Khan').id] = current.longestMinutes() + 60
      candidate.travelMinutes = minutes
      await candidate.save()
    }

    const state = await stateAs(client, meetup, 'Dev Patel')
    assert.notInclude(state.actions, 'ask_closer', 'no button for a wish that can’t be met')

    const response = await post(client, meetup, 'Dev Patel', 'something-else', { want: 'closer' })
    response.assertFlashMessage(
      'notice',
      "There's no closer place that stays fair for everyone, so the place stays as it is."
    )
    assert.equal(await selectedOf(meetup), current.id)
  })

  test('cheaper picks the lowest price below the current one', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const before = await fresh(meetup)
    const current = before.venueCandidates.find((c) => c.id === before.selectedCandidateId)!
    // The fake gives prices 1 to 3; make sure the current place isn't the cheapest.
    current.details = { ...current.venueDetails(), priceLevel: 3 }
    await current.save()

    await post(client, meetup, 'Sara Khan', 'something-else', { want: 'cheaper' })

    const after = await fresh(meetup)
    const next = after.venueCandidates.find((c) => c.id === after.selectedCandidateId)!
    assert.isBelow(next.venueDetails().priceLevel!, 3)
  })

  test('no cheaper button when the place has no price', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const before = await fresh(meetup)
    const current = before.venueCandidates.find((c) => c.id === before.selectedCandidateId)!
    current.details = { kind: 'Café' }
    await current.save()

    const state = await stateAs(client, meetup, 'Sara Khan')
    assert.notInclude(state.actions, 'ask_cheaper')
  })
})

test.group('Agreeing | the organiser', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  async function assistant() {
    const client = new Client({ name: 'test-assistant', version: '0.0.0' })
    const url = `http://${env.get('HOST')}:${env.get('PORT')}/mcp/test-mcp-secret`
    await client.connect(new StreamableHTTPClientTransport(new URL(url)))
    return client
  }

  const body = (result: Awaited<ReturnType<Client['callTool']>>) =>
    JSON.parse((result.content as { text: string }[])[0].text)

  test('can confirm from the assistant, whoever has answered', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const mcp = await assistant()
    const result = body(
      await mcp.callTool({
        name: 'respond_to_proposal',
        arguments: { meetup_id: meetup.id, response: 'confirm' },
      })
    )
    await mcp.close()

    assert.equal(result.meetup.phase, 'confirmed')
    assert.include(result.summary, 'Confirmed:')
    assert.equal(await statusOf(meetup), 'confirmed')
  })

  test('can ask for somewhere closer from the assistant', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const before = await fresh(meetup)
    const mcp = await assistant()
    const result = body(
      await mcp.callTool({
        name: 'respond_to_proposal',
        arguments: { meetup_id: meetup.id, response: 'ask_closer' },
      })
    )
    await mcp.close()

    const after = await fresh(meetup)
    assert.notEqual(after.selectedCandidateId, before.selectedCandidateId)
    assert.equal(result.proposal.venue.candidate_id, after.selectedCandidateId)
    assert.deepEqual(result.proposal.awaiting, ['Sara', 'Dev'])
  })

  test('answering before there is a place is refused with why', async ({ assert }) => {
    const meetup = await createMeetup({
      intent: 'coffee',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }],
      time: { timezone: 'America/New_York', start: '2026-12-01T16:00:00-05:00' },
    })
    const mcp = await assistant()
    const result = await mcp.callTool({
      name: 'respond_to_proposal',
      arguments: { meetup_id: meetup.id, response: 'confirm' },
    })
    await mcp.close()

    assert.isTrue(result.isError)
    assert.equal(body(result).code, 'no_proposal')
    assert.include(body(result).message, 'Waiting for Ahmed and Sara')
  })

  test('can confirm on the page once they have picked their name', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const state = await stateAs(client, meetup, 'Ahmed Abdalla')
    assert.include(state.actions, 'confirm')
    assert.notInclude(state.actions, 'decline', 'the organiser cancels in Slice 5 instead')

    await post(client, meetup, 'Ahmed Abdalla', 'confirm')
    assert.equal(await statusOf(meetup), 'confirmed')
  })

  test('a guest cannot confirm for everyone', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const response = await post(client, meetup, 'Sara Khan', 'confirm')
    response.assertStatus(403)
    assert.equal(await statusOf(meetup), 'planning')
  })
})

test.group('Meetup state | what each viewer sees', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('the venue details, the time and only your own trip and starting point', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const loaded = await fresh(meetup)
    const venue = loaded.venueCandidates.find((c) => c.id === loaded.selectedCandidateId)!

    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(sara.version, 1)
    assert.equal(sara.proposal.venue.name, venue.name)
    assert.deepEqual(sara.proposal.venue.location, { lat: venue.lat, lng: venue.lng })
    assert.equal(sara.proposal.venue.kind, 'Café')
    assert.isNumber(sara.proposal.venue.rating)
    assert.match(sara.proposal.venue.price_label, /^\$+$/)
    assert.match(sara.proposal.venue.maps_url, /^https:\/\/www\.google\.com\/maps/)
    assert.equal(sara.proposal.hours_that_day, 'Tuesday: 7:00 AM – 6:00 PM')
    assert.equal(sara.viewer.starting_point.label, 'Cambridge, MA')
    const saraMinutes = venue.minutesFor(person(meetup, 'Sara Khan').id)!
    assert.equal(sara.proposal.your_trip_minutes, Math.max(5, Math.round(saraMinutes / 5) * 5))

    // Nobody else's starting point or trip is anywhere in it.
    const json = JSON.stringify(sara)
    assert.notInclude(json, 'Providence')
    assert.notInclude(json, 'North Attleboro')
    assert.notInclude(json, 'travel_minutes')
    assert.notInclude(json, '41.824')
  })

  test('someone who has not picked a name sees the place but no trip', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const state = await stateAs(client, meetup)
    assert.isNull(state.viewer)
    assert.isNull(state.proposal.your_trip_minutes)
    assert.deepEqual(state.actions, [])
    assert.notInclude(state.proposal.reason, 'for you')
  })

  test('actions differ by who is looking', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const guest = await stateAs(client, meetup, 'Sara Khan')
    assert.includeMembers(guest.actions, ['accept', 'decline', 'change_starting_point', 'forget'])
    assert.notInclude(guest.actions, 'confirm')
  })
})
