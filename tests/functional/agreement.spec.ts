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
import { FAIRNESS_SLACK_MINUTES, PREFERENCE_SLACK_MINUTES } from '#services/agreement_service'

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
    attendee.claimedAt = DateTime.now()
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
    assert.deepEqual(state.proposal.votes, { up: 1, down: 0 }, 'guests only')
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

  test('everyone coming giving a thumbs up confirms it (Decision 1); the thumbs stay', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await vote(client, meetup, 'Sara Khan', 'up')
    await vote(client, meetup, 'Dev Patel', 'up')

    assert.equal(await statusOf(meetup), 'confirmed')
    const state = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(state.meetup.phase, 'confirmed')
    assert.include(state.actions, 'vote_up')
    assert.notInclude(state.actions, 'choose_place')
    assert.notInclude(state.actions, 'change_starting_point')
    assert.include(state.summary, 'Confirmed:')

    const page = textOf(await pageAs(client, meetup, 'Sara Khan'))
    assert.include(page, 'Confirmed')
    assert.include(page, 'Thumbs up: works for me')

    // A thumbs down after confirmation reaches the organiser but changes nothing.
    await post(client, meetup, 'Sara Khan', 'vote', { vote: 'down', comment: 'Actually, too far' })
    assert.equal(await statusOf(meetup), 'confirmed')
    const host = await stateAs(client, meetup, 'Ahmed Abdalla')
    assert.notInclude(host.actions, 'confirm')
    assert.notInclude(host.actions, 'choose_place')
    const hostPage = textOf(await pageAs(client, meetup, 'Ahmed Abdalla'))
    assert.include(hostPage, 'Actually, too far')
    assert.notInclude(hostPage, 'Offer another place instead')
  })

  test('a thumbs down holds it up, changes nothing on its own, and asks what would work better', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const before = await selectedOf(meetup)
    await vote(client, meetup, 'Dev Patel', 'down')
    await vote(client, meetup, 'Sara Khan', 'up')
    assert.equal(await statusOf(meetup), 'planning')
    assert.equal(await selectedOf(meetup), before)
    assert.equal(await voteOf(person(meetup, 'Dev Patel').id), 'down')

    const devsPage = textOf(await pageAs(client, meetup, 'Dev Patel'))
    assert.include(devsPage, 'Feedback for Ahmed')
    assert.notInclude(textOf(await pageAs(client, meetup, 'Sara Khan')), 'Feedback for Ahmed')

    await vote(client, meetup, 'Dev Patel', 'up')
    assert.equal(await statusOf(meetup), 'confirmed')
  })

  test('the comment is kept with the thumbs down, and a thumbs up clears it', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await post(client, meetup, 'Dev Patel', 'vote', { vote: 'down', comment: '  Too loud  ' })
    const dev = await Attendee.findOrFail(person(meetup, 'Dev Patel').id)
    assert.equal(dev.voteComment, 'Too loud')
    const state = await stateAs(client, meetup, 'Dev Patel')
    assert.equal(state.viewer.vote_comment, 'Too loud')
    assert.include(textOf(await pageAs(client, meetup, 'Dev Patel')), 'Too loud</textarea>')

    // Pressing the thumb again without a comment keeps it.
    await vote(client, meetup, 'Dev Patel', 'down')
    await dev.refresh()
    assert.equal(dev.voteComment, 'Too loud')

    await vote(client, meetup, 'Dev Patel', 'up')
    await dev.refresh()
    assert.isNull(dev.voteComment)
  })

  test('tapping your thumb again takes the vote back; the comment box keeps it', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const thumb = (choice: 'up' | 'down') =>
      post(client, meetup, 'Dev Patel', 'vote', { vote: choice, toggle: '1' })
    const dev = await Attendee.findOrFail(person(meetup, 'Dev Patel').id)

    await thumb('up')
    await dev.refresh()
    assert.equal(dev.vote, 'up')
    await thumb('up')
    await dev.refresh()
    assert.isNull(dev.vote)

    // A thumbs down with a comment: Send again keeps it, the thumb takes it back.
    await thumb('down')
    await post(client, meetup, 'Dev Patel', 'vote', { vote: 'down', comment: 'Too far' })
    await post(client, meetup, 'Dev Patel', 'vote', { vote: 'down', comment: 'Much too far' })
    await dev.refresh()
    assert.equal(dev.vote, 'down')
    assert.equal(dev.voteComment, 'Much too far')
    await thumb('down')
    await dev.refresh()
    assert.isNull(dev.vote)
    assert.isNull(dev.voteComment)
    const state = await stateAs(client, meetup, 'Dev Patel')
    assert.deepEqual(state.proposal.votes, { up: 0, down: 0 })
  })

  test('the organiser decides rather than votes', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    const state = await stateAs(client, meetup, 'Ahmed Abdalla')
    assert.notInclude(state.actions, 'vote_up')
    assert.includeMembers(state.actions, ['confirm', 'choose_place'])
    assert.notInclude(textOf(await pageAs(client, meetup, 'Ahmed Abdalla')), 'Thumbs up')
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

test.group('Agreeing | the organiser decides', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('sees each vote and comment; guests see neither', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await vote(client, meetup, 'Sara Khan', 'up')
    await post(client, meetup, 'Dev Patel', 'vote', { vote: 'down', comment: 'Somewhere quieter?' })

    const host = await stateAs(client, meetup, 'Ahmed Abdalla')
    assert.deepEqual(
      host.proposal.feedback.map((f: { first_name: string; vote: string; comment: string }) => [
        f.first_name,
        f.vote,
        f.comment,
      ]),
      [
        ['Ahmed', 'up', null],
        ['Sara', 'up', null],
        ['Dev', 'down', 'Somewhere quieter?'],
      ]
    )
    assert.include(host.summary, 'Dev gave it a thumbs down: "Somewhere quieter?"')
    const page = textOf(await pageAs(client, meetup, 'Ahmed Abdalla'))
    assert.include(page, 'What people said')
    assert.include(page, 'Somewhere quieter?')
    assert.include(page, 'Offer another place instead')

    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.isNull(sara.proposal.feedback)
    assert.deepEqual(sara.proposal.alternatives, [])
    assert.notInclude(JSON.stringify(sara), 'quieter')
    assert.notInclude(textOf(await pageAs(client, meetup, 'Sara Khan')), 'quieter')
  })

  test('offers the other places found that stay fair, fairest first', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const loaded = await fresh(meetup)
    const fairest = loaded.venueCandidates.find((c) => c.rank === 1)!
    // One place is far too long a trip for Sara.
    const far = loaded.venueCandidates.find((c) => c.rank === 2)!
    far.travelMinutes = {
      ...(far.travelMinutes as Record<string, number>),
      [person(meetup, 'Sara Khan').id]: fairest.longestMinutes() + FAIRNESS_SLACK_MINUTES + 1,
    }
    await far.save()

    const host = await stateAs(client, meetup, 'Ahmed Abdalla')
    const ids = host.proposal.alternatives.map((a: { candidate_id: string }) => a.candidate_id)
    assert.notInclude(ids, fairest.id, 'not the place already on offer')
    assert.notInclude(ids, far.id, 'not a place unfair to someone')
    const ranks = ids.map((id: string) => loaded.venueCandidates.find((c) => c.id === id)!.rank)
    assert.deepEqual(
      ranks,
      [...ranks].sort((a, b) => a - b)
    )
  })

  /**
   * Sara's longest trip to each place found: the fairest stays as it is,
   * the others take `extra` minutes more than the fairest's longest trip.
   * Every place is marked as matching the preference or not, as one search
   * with or without the preference would leave them.
   */
  async function withTrips(
    meetup: Meetup,
    matchesPreference: boolean | null,
    extraByRank: Record<number, number>
  ) {
    const loaded = await fresh(meetup)
    const fairest = loaded.venueCandidates.find((c) => c.rank === 1)!
    const fairestLongest = fairest.longestMinutes()
    for (const candidate of loaded.venueCandidates) {
      candidate.matchesPreference = matchesPreference
      const extra = extraByRank[candidate.rank]
      if (extra !== undefined) {
        candidate.travelMinutes = {
          ...(candidate.travelMinutes as Record<string, number>),
          [person(meetup, 'Sara Khan').id]: fairestLongest + extra,
        }
      }
      await candidate.save()
    }
    return loaded.venueCandidates
  }

  const offeredRanks = async (client: ApiClient, meetup: Meetup) => {
    const host = await stateAs(client, meetup, 'Ahmed Abdalla')
    const loaded = await fresh(meetup)
    return host.proposal.alternatives.map(
      (a: { candidate_id: string }) =>
        loaded.venueCandidates.find((c) => c.id === a.candidate_id)!.rank
    )
  }

  test('places matching the venue preference may run longer, so there is still a choice', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await withTrips(meetup, true, {
      2: FAIRNESS_SLACK_MINUTES + 5,
      3: PREFERENCE_SLACK_MINUTES,
      4: PREFERENCE_SLACK_MINUTES + 1,
    })

    const ranks = await offeredRanks(client, meetup)

    assert.include(ranks, 2, 'past the usual limit, within the preference limit')
    assert.include(ranks, 3, 'exactly at the preference limit')
    assert.notInclude(ranks, 4, 'past the preference limit')
    const host = await stateAs(client, meetup, 'Ahmed Abdalla')
    assert.include(host.actions, 'choose_place')
    assert.include(
      textOf(await pageAs(client, meetup, 'Ahmed Abdalla')),
      'Offer another place instead'
    )
  })

  test('without a matching preference, places keep the usual limit', async ({ client, assert }) => {
    for (const matchesPreference of [null, false]) {
      const meetup = await proposedMeetup(client)
      await withTrips(meetup, matchesPreference, {
        2: FAIRNESS_SLACK_MINUTES,
        3: FAIRNESS_SLACK_MINUTES + 5,
      })

      const ranks = await offeredRanks(client, meetup)

      assert.include(ranks, 2, `${matchesPreference}: at the usual limit`)
      assert.notInclude(ranks, 3, `${matchesPreference}: past the usual limit`)
    }
  })

  test('offering another place puts it on offer and everyone votes again', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await vote(client, meetup, 'Sara Khan', 'up')
    await post(client, meetup, 'Dev Patel', 'vote', { vote: 'down', comment: 'Too far' })
    const host = await stateAs(client, meetup, 'Ahmed Abdalla')
    assert.deepEqual(host.proposal.votes, { up: 1, down: 1 })
    const pick = host.proposal.alternatives[0]

    const response = await post(client, meetup, 'Ahmed Abdalla', 'choose', {
      candidate_id: pick.candidate_id,
    })
    response.assertFlashMessage('notice', `Everyone can now vote on ${pick.name}.`)

    assert.equal(await selectedOf(meetup), pick.candidate_id)
    const dev = await Attendee.findOrFail(person(meetup, 'Dev Patel').id)
    assert.isNull(dev.vote)
    assert.isNull(dev.voteComment)
    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(sara.proposal.venue.candidate_id, pick.candidate_id)
    assert.deepEqual(sara.proposal.votes, { up: 0, down: 0 })
    assert.isFalse(sara.proposal.is_fairest)
    assert.include(sara.proposal.reason, 'still fair for the group')
  })

  test('a guest cannot offer another place, and an unknown place is refused', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    const before = await selectedOf(meetup)
    const host = await stateAs(client, meetup, 'Ahmed Abdalla')

    const guest = await post(client, meetup, 'Sara Khan', 'choose', {
      candidate_id: host.proposal.alternatives[0].candidate_id,
    })
    guest.assertStatus(403)

    const unknown = await post(client, meetup, 'Ahmed Abdalla', 'choose', {
      candidate_id: '00000000-0000-4000-8000-000000000000',
    })
    unknown.assertFlashMessage(
      'notice',
      "That place can't be offered, so the place stays as it is."
    )
    assert.equal(await selectedOf(meetup), before)
  })
})

test.group('Agreeing | a guest suggests a place', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  /** Search the venues as that guest, then thumbs down with the first match. */
  async function suggest(client: ApiClient, meetup: Meetup, as: string, query: string) {
    const search = await client
      .get(`/m/${meetup.linkToken}/venues?q=${encodeURIComponent(query)}&session=s1`)
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, as).id))
    const [first] = search.body().suggestions
    await post(client, meetup, as, 'vote', {
      vote: 'down',
      comment: `How about ${first.mainText}?`,
      place_id: first.placeId,
      place_name: first.mainText,
      session_token: 's1',
    })
    return first
  }

  /** Thumbs down suggesting a made-up place at this point. */
  const suggestAt = (client: ApiClient, meetup: Meetup, as: string, lat: number, lng: number) =>
    post(client, meetup, as, 'vote', {
      vote: 'down',
      place_id: `fake-venue:${lat}:${lng}`,
      place_name: 'Far Away Diner',
      session_token: 's1',
    })

  const suggestionOf = (state: any, firstName: string) =>
    state.proposal.feedback.find((f: { first_name: string }) => f.first_name === firstName)
      .suggestion

  test('the organiser sees the suggestion with its fairness and can offer it in one tap', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await vote(client, meetup, 'Sara Khan', 'up')
    const picked = await suggest(client, meetup, 'Dev Patel', 'Lantern')

    const host = await stateAs(client, meetup, 'Ahmed Abdalla')
    const suggestion = suggestionOf(host, 'Dev')
    assert.equal(suggestion.name, 'Lantern House')
    assert.equal(suggestion.place_id, picked.placeId)
    assert.isTrue(suggestion.within_fairness)
    assert.isTrue(suggestion.reachable)
    assert.match(suggestion.maps_url, /query_place_id=/)
    assert.include(host.summary, 'They suggest Lantern House')
    const hostPage = textOf(await pageAs(client, meetup, 'Ahmed Abdalla'))
    assert.include(hostPage, 'Suggests')
    assert.include(hostPage, "Offer Lantern House, Dev's suggestion")
    // Not one of the places found.
    assert.notInclude(
      host.proposal.alternatives.map((a: { candidate_id: string }) => a.candidate_id),
      suggestion.candidate_id
    )

    // Only Dev and the organiser know about it.
    const dev = await stateAs(client, meetup, 'Dev Patel')
    assert.equal(dev.viewer.suggestion.name, 'Lantern House')
    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.notInclude(JSON.stringify(sara), 'Lantern')

    await post(client, meetup, 'Ahmed Abdalla', 'choose', {
      candidate_id: suggestion.candidate_id,
    })
    const after = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(after.proposal.venue.name, 'Lantern House')
    assert.isFalse(after.proposal.is_fairest)
    assert.deepEqual(after.proposal.votes, { up: 0, down: 0 })
    assert.isNumber(after.proposal.your_trip_minutes)
  })

  test("a suggestion alone changes what the organiser's page watches", async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await post(client, meetup, 'Dev Patel', 'vote', { vote: 'down', comment: 'Too far' })
    const status = async () => {
      const response = await client.get(`/m/${meetup.linkToken}/status`)
      return response.body().fingerprint
    }
    const before = await status()

    // Same comment, now with a place.
    await suggestAt(client, meetup, 'Dev Patel', 42.1, -71.3)
    assert.notEqual(await status(), before)
  })

  test("a guest's suggestion on offer stays when the organiser moves the time", async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await suggestAt(client, meetup, 'Dev Patel', 42.1, -71.3)
    const host = await stateAs(client, meetup, 'Ahmed Abdalla')
    const offered = suggestionOf(host, 'Dev')
    await post(client, meetup, 'Ahmed Abdalla', 'choose', { candidate_id: offered.candidate_id })

    await post(client, meetup, 'Ahmed Abdalla', 'time', {
      mode: 'start',
      start: '2026-12-01T17:00',
    })
    const sara = await stateAs(client, meetup, 'Sara Khan')
    assert.equal(sara.proposal.venue.candidate_id, offered.candidate_id)
  })

  test("a thumbs up drops the guest's suggestion", async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await suggest(client, meetup, 'Dev Patel', 'Lantern')
    await vote(client, meetup, 'Dev Patel', 'up')

    const host = await stateAs(client, meetup, 'Ahmed Abdalla')
    assert.isNull(suggestionOf(host, 'Dev'))
    const loaded = await fresh(meetup)
    assert.isUndefined(loaded.venueCandidates.find((c) => c.suggestedBy !== null))
  })

  test('a new suggestion replaces the earlier one', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await suggest(client, meetup, 'Dev Patel', 'Lantern')
    await suggest(client, meetup, 'Dev Patel', 'Juniper')

    const loaded = await fresh(meetup)
    const suggested = loaded.venueCandidates.filter((c) => c.suggestedBy !== null)
    assert.deepEqual(
      suggested.map((c) => c.name),
      ['Juniper']
    )
  })

  test('a place far out of the way can still be offered, flagged; one someone cannot reach cannot', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await suggestAt(client, meetup, 'Dev Patel', 42.9, -71.0)
    await suggestAt(client, meetup, 'Sara Khan', 45.5, -68.5)

    const host = await stateAs(client, meetup, 'Ahmed Abdalla')
    const far = suggestionOf(host, 'Dev')
    assert.isFalse(far.within_fairness)
    assert.isTrue(far.reachable)
    const unreachable = suggestionOf(host, 'Sara')
    assert.isFalse(unreachable.reachable)
    const page = textOf(await pageAs(client, meetup, 'Ahmed Abdalla'))
    assert.include(page, 'A much longer trip for someone than the fairest place.')
    assert.include(page, "Someone can't get there by car, so it can't be offered.")

    const refused = await post(client, meetup, 'Ahmed Abdalla', 'choose', {
      candidate_id: unreachable.candidate_id,
    })
    refused.assertFlashMessage(
      'notice',
      "That place can't be offered, so the place stays as it is."
    )
    await post(client, meetup, 'Ahmed Abdalla', 'choose', { candidate_id: far.candidate_id })
    const loaded = await fresh(meetup)
    assert.equal(loaded.selectedCandidateId, far.candidate_id)
    // The other suggestion went with the new round of votes.
    assert.isUndefined(
      loaded.venueCandidates.find((c) => c.name === 'Far Away Diner' && c.id !== far.candidate_id)
    )
  })

  test('venue search is only for someone who has picked their name', async ({ client }) => {
    const meetup = await proposedMeetup(client)
    const response = await client.get(`/m/${meetup.linkToken}/venues?q=Lantern`)
    response.assertStatus(403)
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
        name: 'update_meetup',
        arguments: { meetup_id: meetup.id, confirmed: true },
      })
    )
    await mcp.close()

    assert.equal(result.meetup.phase, 'confirmed')
    assert.include(result.summary, 'Confirmed:')
    assert.equal(await statusOf(meetup), 'confirmed')
  })

  test('can offer another place from the assistant, after reading the feedback', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)
    await post(client, meetup, 'Dev Patel', 'vote', { vote: 'down', comment: 'Too far' })
    const mcp = await assistant()
    const seen = body(
      await mcp.callTool({ name: 'get_meetup', arguments: { meetup_id: meetup.id } })
    )
    assert.equal(
      seen.proposal.feedback.find((f: { first_name: string }) => f.first_name === 'Dev').comment,
      'Too far'
    )
    const pick = seen.proposal.alternatives[0].candidate_id

    const result = body(
      await mcp.callTool({
        name: 'update_meetup',
        arguments: { meetup_id: meetup.id, selected_candidate_id: pick },
      })
    )
    const refused = await mcp.callTool({
      name: 'update_meetup',
      arguments: { meetup_id: meetup.id, selected_candidate_id: 'not-a-place' },
    })
    await mcp.close()

    assert.equal(result.proposal.venue.candidate_id, pick)
    assert.include(result.summary, `Everyone can now vote on ${result.proposal.venue.name}.`)
    assert.deepEqual(result.proposal.awaiting, ['Sara', 'Dev'])
    assert.isTrue(refused.isError)
    assert.equal(body(refused).code, 'not_an_alternative')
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
      name: 'update_meetup',
      arguments: { meetup_id: meetup.id, confirmed: true },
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
    assert.notInclude(guest.actions, 'choose_place')
  })
})
