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

async function voteOf(attendeeId: string) {
  const attendee = await Attendee.findOrFail(attendeeId)
  return attendee.vote
}

const vote = (client: ApiClient, meetup: Meetup, as: string, choice: 'up' | 'down') =>
  post(client, meetup, as, 'vote', { vote: choice })
const rsvp = (client: ApiClient, meetup: Meetup, as: string, answer: 'yes' | 'no') =>
  post(client, meetup, as, 'rsvp', { rsvp: answer })

async function pageAs(client: ApiClient, meetup: Meetup, as: string) {
  return client
    .get(`/m/${meetup.linkToken}`)
    .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, as).id))
}

async function stateAs(client: ApiClient, meetup: Meetup, as?: string) {
  const request = client.get(`/m/${meetup.linkToken}/state`)
  if (as) request.withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, as).id))
  const response = await request
  return response.body()
}

const textOf = (response: { text(): string }) =>
  response.text().replaceAll('&#39;', "'").replaceAll('&#x27;', "'").replaceAll('&amp;', '&')

test.group('Agreeing | thumbs up or down', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('one thumbs up leaves it proposed; the list of who is coming stays the same', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await vote(client, meetup, 'Sara Khan', 'up')

    const state = await stateAs(client, meetup, 'Dev Patel')
    assert.equal(state.meetup.phase, 'proposed')
    assert.deepEqual(state.proposal.votes, { up: 2, down: 0 })
    assert.deepEqual(state.proposal.awaiting, ['Dev'])
    assert.deepEqual(
      state.attendees.map((a: { first_name: string; rsvp: string; vote: string | null }) => [
        a.first_name,
        a.rsvp,
        a.vote,
      ]),
      [
        ['Ahmed', 'yes', 'up'],
        ['Sara', 'yes', 'up'],
        ['Dev', 'yes', null],
      ]
    )
    const page = textOf(await pageAs(client, meetup, 'Dev Patel'))
    assert.include(page, 'Agreeing on a place')
    assert.include(page, 'Thumbs up: works for me')
    assert.notInclude(page, 'Waiting for')
    // "Who's coming" shows RSVPs only, unchanged by votes.
    assert.equal(page.split('data-state="responded"').length - 1, 3)
  })

  test('everyone coming giving a thumbs up confirms it (Decision 1), and voting stops', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await vote(client, meetup, 'Sara Khan', 'up')
    await vote(client, meetup, 'Dev Patel', 'up')

    assert.equal(await statusOf(meetup), 'confirmed')
    const state = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(state.meetup.phase, 'confirmed')
    assert.notInclude(state.actions, 'vote_up')
    assert.notInclude(state.actions, 'ask_closer')
    assert.notInclude(state.actions, 'change_starting_point')
    assert.include(state.summary, 'Confirmed:')

    const page = textOf(await pageAs(client, meetup, 'Sara Khan'))
    assert.include(page, 'Confirmed')
    assert.notInclude(page, 'Thumbs up')
  })

  test('a thumbs down holds it up and offers something else; switching thumbs is one choice', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await vote(client, meetup, 'Dev Patel', 'down')
    await vote(client, meetup, 'Sara Khan', 'up')
    assert.equal(await statusOf(meetup), 'planning')
    assert.equal(await voteOf(person(meetup, 'Dev Patel').id), 'down')
    assert.include(textOf(await pageAs(client, meetup, 'Dev Patel')), 'Closer to me')
    assert.notInclude(textOf(await pageAs(client, meetup, 'Sara Khan')), 'Closer to me')

    await vote(client, meetup, 'Dev Patel', 'up')
    assert.equal(await statusOf(meetup), 'confirmed')
  })

  test('the organiser voting down keeps it from confirming on its own', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await vote(client, meetup, 'Ahmed Abdalla', 'down')
    await vote(client, meetup, 'Sara Khan', 'up')
    await vote(client, meetup, 'Dev Patel', 'up')
    assert.equal(await statusOf(meetup), 'planning')
  })

  test('only someone who has picked their name can vote', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const response = await client
      .post(`/m/${meetup.linkToken}/vote`)
      .form({ vote: 'up' })
      .withCsrfToken()
    response.assertStatus(403)
    assert.isNull(await voteOf(person(meetup, 'Sara Khan').id))
  })

  test('a changed starting point brings a new proposal and clears the votes', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await vote(client, meetup, 'Sara Khan', 'up')

    await post(client, meetup, 'Dev Patel', 'start', { place_id: 'fake-pawtucket' })

    const state = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(state.meetup.phase, 'proposed')
    assert.isNull(state.viewer.vote)
  })
})

test.group("Agreeing | can't make it", (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test("a guest who can't make it is out of the plan, and the others can still confirm", async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await vote(client, meetup, 'Sara Khan', 'up')
    await rsvp(client, meetup, 'Dev Patel', 'no')

    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(sara.meetup.phase, 'proposed')
    // The group changed, so the place was looked for again, for Ahmed and Sara.
    assert.isNull(sara.viewer.vote)
    assert.include(sara.summary, "Dev can't make it.")
    const dev = sara.attendees.find((a: { first_name: string }) => a.first_name === 'Dev')
    assert.equal(dev.rsvp, 'no')
    assert.equal(dev.presence, 'declined')
    const loaded = await fresh(meetup)
    const venue = loaded.venueCandidates.find((c) => c.id === loaded.selectedCandidateId)!
    assert.isNull(venue.minutesFor(person(meetup, 'Dev Patel').id))

    const devsState = await stateAs(client, meetup, 'Dev Patel')
    assert.notInclude(devsState.actions, 'vote_up')
    assert.include(devsState.actions, 'rsvp_yes')
    assert.include(textOf(await pageAs(client, meetup, 'Sara Khan')), "Can't make it")

    await vote(client, meetup, 'Sara Khan', 'up')
    assert.equal(await statusOf(meetup), 'confirmed')
  })

  test("I can't make it shows only in your open row; declined, the row offers coming after all", async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const closed = textOf(await pageAs(client, meetup, 'Dev Patel'))
    assert.include(closed, 'Coming from')
    assert.notInclude(closed, "I can't make it")

    const open = await client
      .get(`/m/${meetup.linkToken}?change=1`)
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Dev Patel').id))
    assert.include(textOf(open), "I can't make it")

    await rsvp(client, meetup, 'Dev Patel', 'no')
    const declined = textOf(await pageAs(client, meetup, 'Dev Patel'))
    assert.include(declined, 'I can make it after all')
    assert.notInclude(declined, "You can't make it")
  })

  test('saying so before giving a starting point counts them as in', async ({ client, assert }) => {
    const meetup = await createMeetup({
      intent: 'coffee',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }, { fullName: 'Dev Patel' }],
      organiserStartingPoint: {
        place: { lat: 41.9837, lng: -71.3495, label: 'North Attleboro, MA' },
      },
      time: { timezone: 'America/New_York', start: '2026-12-01T16:00:00-05:00' },
    })
    await post(client, meetup, 'Sara Khan', 'start', { place_id: 'fake-kendall-square' })
    await rsvp(client, meetup, 'Dev Patel', 'no')

    const state = await stateAs(client, meetup, 'Sara Khan')
    assert.isTrue(state.everyone_in)
    assert.equal(state.meetup.phase, 'proposed')
  })

  test('coming after all keeps the starting point and looks again', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await rsvp(client, meetup, 'Dev Patel', 'no')
    await rsvp(client, meetup, 'Dev Patel', 'yes')

    const dev = await stateAs(client, meetup, 'Dev Patel')
    assert.equal(dev.viewer.rsvp, 'yes')
    assert.equal(dev.viewer.starting_point.label, 'Providence, RI')
    assert.isNumber(dev.proposal.your_trip_minutes)
  })

  test('once confirmed, the place stands when someone drops out', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await post(client, meetup, 'Ahmed Abdalla', 'confirm')
    const before = await selectedOf(meetup)

    await rsvp(client, meetup, 'Dev Patel', 'no')
    assert.equal(await statusOf(meetup), 'confirmed')
    assert.equal(await selectedOf(meetup), before)
  })

  test('the organiser has no RSVP to give', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const state = await stateAs(client, meetup, 'Ahmed Abdalla')
    assert.notInclude(state.actions, 'rsvp_no')
    await rsvp(client, meetup, 'Ahmed Abdalla', 'no')
    const ahmed = await Attendee.findOrFail(person(meetup, 'Ahmed Abdalla').id)
    assert.equal(ahmed.state, 'responded')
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
    await vote(client, meetup, 'Sara Khan', 'up')

    const response = await post(client, meetup, 'Dev Patel', 'something-else', { want: 'closer' })
    response.assertFlashMessage(
      'notice',
      "Here's a place closer to you. Everyone can vote on it again."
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

    // Everyone votes again; Dev counts as a thumbs up for what he asked for.
    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.isNull(sara.viewer.vote)
    assert.isFalse(sara.proposal.is_fairest)
    assert.include(sara.proposal.reason, 'still fair for the group')
    const devState = await stateAs(client, meetup, 'Dev Patel')
    assert.equal(devState.viewer.vote, 'up')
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

  test('another place offers the next fairest, even to whoever is already closest', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const before = await fresh(meetup)
    const current = before.venueCandidates.find((c) => c.id === before.selectedCandidateId)!
    // Every other place is a longer trip for Sara, so nothing is closer for her.
    const sara = person(meetup, 'Sara Khan')
    for (const candidate of before.venueCandidates.filter((c) => c.id !== current.id)) {
      const minutes = { ...(candidate.travelMinutes as Record<string, number>) }
      minutes[sara.id] = current.minutesFor(sara.id)! + 1
      candidate.travelMinutes = minutes
      await candidate.save()
    }

    await vote(client, meetup, 'Sara Khan', 'down')
    const state = await stateAs(client, meetup, 'Sara Khan')
    assert.notInclude(state.actions, 'ask_closer')
    assert.include(state.actions, 'ask_other')
    assert.include(textOf(await pageAs(client, meetup, 'Sara Khan')), 'Another place')

    const response = await post(client, meetup, 'Sara Khan', 'something-else', { want: 'other' })
    response.assertFlashMessage('notice', "Here's another place. Everyone can vote on it again.")
    const after = await fresh(meetup)
    const next = after.venueCandidates.find((c) => c.id === after.selectedCandidateId)!
    const fairRanks = after.venueCandidates
      .filter(
        (c) =>
          c.id !== current.id &&
          c.longestMinutes() <= current.longestMinutes() + FAIRNESS_SLACK_MINUTES
      )
      .map((c) => c.rank)
    assert.equal(next.rank, Math.min(...fairRanks.filter((rank) => rank > current.rank)))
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
    assert.notInclude(state.actions, 'rsvp_no', 'the organiser cancels in Slice 5 instead')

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
    assert.includeMembers(guest.actions, [
      'vote_up',
      'vote_down',
      'rsvp_no',
      'change_starting_point',
      'forget',
    ])
    assert.notInclude(guest.actions, 'confirm')
  })
})
