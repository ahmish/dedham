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
 * Regression tests for the four problems found in the 2026-11-30 review
 * (GitHub issues #2-#5): script injection through meetup text, anyone
 * resetting a meetup by searching again, "Not me" undoing a cancellation
 * or confirmation, and a guest taking the organiser's name.
 */

const cookieFor = (meetup: Meetup) => `me_${meetup.id}`
const person = (meetup: Meetup, fullName: string) =>
  meetup.attendees.find((attendee) => attendee.fullName === fullName)!

/** The cookie of a browser holding this attendee's claim (claiming a guest first). */
async function claimedAs(attendeeId: string) {
  const attendee = await Attendee.findOrFail(attendeeId)
  if (!attendee.claimToken) {
    attendee.claimToken = `test-token-${attendee.id}`
    attendee.claimedAt = DateTime.now()
    await attendee.save()
  }
  return `${attendee.id}.${attendee.claimToken}`
}

async function newMeetup(venuePreference?: string) {
  return createMeetup({
    intent: 'coffee',
    venuePreference,
    organiserName: 'Ahmed Abdalla',
    invitees: [{ fullName: 'Sara Khan' }, { fullName: 'Dev Patel' }],
    organiserStartingPoint: {
      place: { lat: 41.9837, lng: -71.3495, label: 'North Attleboro, MA' },
    },
    time: { timezone: 'America/New_York', start: '2037-12-01T16:00:00-05:00' },
  })
}

/** A form post as the browser holding this attendee's name. */
async function postAs(client: ApiClient, meetup: Meetup, path: string, as: string, form = {}) {
  const cookie = await claimedAs(person(meetup, as).id)
  return client
    .post(`/m/${meetup.linkToken}${path}`)
    .form(form)
    .withEncryptedCookie(cookieFor(meetup), cookie)
    .withCsrfToken()
    .redirects(0)
}

/** A meetup with a place on offer: Sara and Dev have said where they're coming from. */
async function proposedMeetup(client: ApiClient) {
  const meetup = await newMeetup()
  await postAs(client, meetup, '/start', 'Sara Khan', { place_id: 'fake-kendall-square' })
  await postAs(client, meetup, '/start', 'Dev Patel', { place_id: 'fake-providence' })
  return meetup
}

const fresh = (meetup: Meetup) =>
  Meetup.query()
    .where('id', meetup.id)
    .preload('attendees')
    .preload('venueCandidates')
    .firstOrFail()

async function setStatus(meetup: Meetup, status: string) {
  const loaded = await Meetup.findOrFail(meetup.id)
  loaded.status = status
  await loaded.save()
}

async function mcp(name: string, args: Record<string, unknown>) {
  const client = new Client({ name: 'test-assistant', version: '0.0.0' })
  const url = `http://${env.get('HOST')}:${env.get('PORT')}/mcp`
  await client.connect(new StreamableHTTPClientTransport(new URL(url)))
  const result = await client.callTool({ name, arguments: args })
  await client.close()
  const [first] = result.content as { text: string }[]
  return JSON.parse(first.text)
}

test.group('Safeguards | meetup text never runs as script (#2)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('no server data sits inside the JavaScript in x-data', async ({ client, assert }) => {
    const meetup = await newMeetup("',(globalThis.__x='ran'),'")
    const page = await client.get(`/m/${meetup.linkToken}`)

    const scripts = [...page.text().matchAll(/x-data="([^"]*)"/g)].map(([, code]) => code)
    assert.isAbove(scripts.length, 0)
    for (const code of scripts) {
      // Values come from data attributes, so no link, token or meetup text is in the code.
      assert.notInclude(code, 'globalThis', code)
      assert.notInclude(code, '/m/', code)
      assert.notInclude(code, meetup.linkToken, code)
    }
    // The preference is still shown, as text.
    page.assertTextIncludes('Looking for: &#x27;,(globalThis.__x=&#x27;ran&#x27;),&#x27;')
  })

  test('the change fingerprint is a hash, not the meetup text', async ({ client, assert }) => {
    const meetup = await newMeetup('Italian')
    const status = await client.get(`/m/${meetup.linkToken}/status`)
    const fingerprint = status.body().fingerprint
    assert.match(fingerprint, /^[\w-]{22}$/)
    assert.notInclude(fingerprint, 'Italian')
  })
})

test.group('Safeguards | searching again (#3)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('needs someone who picked their name', async ({ client }) => {
    const meetup = await proposedMeetup(client)
    const response = await client
      .post(`/m/${meetup.linkToken}/propose`)
      .withCsrfToken()
      .redirects(0)
    response.assertStatus(403)
  })

  test('{case}: changes nothing')
    .with([
      { case: 'with a place already on offer', status: null },
      { case: 'on a confirmed meetup', status: 'confirmed' },
      { case: 'on a cancelled meetup', status: 'cancelled' },
    ])
    .run(async ({ client, assert }, { status }) => {
      const meetup = await proposedMeetup(client)
      if (status) await setStatus(meetup, status)
      const before = await fresh(meetup)

      await postAs(client, meetup, '/propose', 'Sara Khan')

      const after = await fresh(meetup)
      assert.equal(after.status, before.status)
      assert.equal(after.selectedCandidateId, before.selectedCandidateId)
      assert.sameMembers(
        after.venueCandidates.map((c) => c.id),
        before.venueCandidates.map((c) => c.id)
      )
    })
})

test.group('Safeguards | "Not me" and changes on finished meetups (#4)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('"Not me" on a cancelled meetup keeps it cancelled', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await setStatus(meetup, 'cancelled')

    await postAs(client, meetup, '/me/forget', 'Sara Khan')

    const after = await fresh(meetup)
    assert.equal(after.status, 'cancelled')
    assert.isAbove(after.venueCandidates.length, 0)
    assert.equal(person(after, 'Sara Khan').state, 'responded')
  })

  test('"Not me" on a confirmed meetup keeps the confirmed place', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await setStatus(meetup, 'confirmed')
    const before = await fresh(meetup)

    await postAs(client, meetup, '/me/forget', 'Sara Khan')

    const after = await fresh(meetup)
    assert.equal(after.status, 'confirmed')
    assert.equal(after.selectedCandidateId, before.selectedCandidateId)
    // Sara herself is reset, so whoever she really is can claim the name.
    const sara = person(after, 'Sara Khan')
    assert.equal(sara.state, 'invited')
    assert.isNull(sara.claimToken)
  })

  test('"Not me" while planning still drops the proposal, as before', async ({
    client,
    assert,
  }) => {
    const meetup = await proposedMeetup(client)

    await postAs(client, meetup, '/me/forget', 'Sara Khan')

    const after = await fresh(meetup)
    assert.equal(after.status, 'planning')
    assert.lengthOf(after.venueCandidates, 0)
    assert.isNull(after.selectedCandidateId)
  })

  test('a new starting point on a cancelled meetup changes nothing', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await setStatus(meetup, 'cancelled')

    await postAs(client, meetup, '/start', 'Sara Khan', { place_id: 'fake-somerville' })

    const after = await fresh(meetup)
    assert.equal(after.status, 'cancelled')
    assert.equal(person(after, 'Sara Khan').originLabel, 'Cambridge, MA')
  })

  test('a new starting point on a confirmed meetup keeps the place', async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await setStatus(meetup, 'confirmed')
    const before = await fresh(meetup)

    await postAs(client, meetup, '/start', 'Sara Khan', { place_id: 'fake-somerville' })

    const after = await fresh(meetup)
    assert.equal(after.status, 'confirmed')
    assert.equal(after.selectedCandidateId, before.selectedCandidateId)
    assert.equal(person(after, 'Sara Khan').originLabel, 'Somerville, MA')
  })

  test("can't make it on a cancelled meetup changes nothing", async ({ client, assert }) => {
    const meetup = await proposedMeetup(client)
    await setStatus(meetup, 'cancelled')

    await postAs(client, meetup, '/rsvp', 'Sara Khan', { rsvp: 'no' })

    const after = await fresh(meetup)
    assert.equal(after.status, 'cancelled')
    assert.equal(person(after, 'Sara Khan').state, 'responded')
  })
})

test.group("Safeguards | the organiser's name (#5)", (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test("nobody can claim the organiser's name on the page", async ({ client, assert }) => {
    // Made through an assistant, with no starting point for the organiser.
    const meetup = await createMeetup({
      intent: 'coffee',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }],
      time: { timezone: 'America/New_York', start: '2037-12-01T16:00:00-05:00' },
    })
    const organiser = person(meetup, 'Ahmed Abdalla')

    const response = await client
      .post(`/m/${meetup.linkToken}/me`)
      .form({ attendee_id: organiser.id })
      .withCsrfToken()
      .redirects(0)

    assert.isUndefined(response.cookie(cookieFor(meetup))?.value)
    const page = await client.get(`/m/${meetup.linkToken}`)
    assert.notInclude(page.text(), "I'm Ahmed Abdalla")
    page.assertTextIncludes("I'm Sara Khan")
    // The organiser's row reads as not answered yet, not as someone responding.
    assert.notInclude(page.text(), 'Responding…')
  })

  test('the organiser link from create_meetup signs a browser in as the organiser', async ({
    client,
    assert,
  }) => {
    const created = await mcp('create_meetup', {
      organiser_name: 'Ahmed Abdalla',
      invitees: [{ full_name: 'Sara Khan' }],
      time: { timezone: 'America/New_York', start: '2037-12-01T16:00:00-05:00' },
    })
    assert.match(created.organiser_link, /\/m\/[\w-]+\/organiser\/[\w-]+$/)
    assert.include(created.summary, created.organiser_link)

    const path = new URL(created.organiser_link).pathname
    const response = await client.get(path).redirects(0)

    const meetup = await Meetup.query().preload('attendees').firstOrFail()
    response.assertStatus(302)
    response.assertHeader('location', `/m/${meetup.linkToken}`)
    const organiser = person(meetup, 'Ahmed Abdalla')
    assert.equal(
      response.cookie(cookieFor(meetup))?.value,
      `${organiser.id}.${organiser.claimToken}`
    )
  })

  test('a wrong organiser link is not found', async ({ client }) => {
    const meetup = await newMeetup()
    const response = await client.get(`/m/${meetup.linkToken}/organiser/not-the-key`).redirects(0)
    response.assertStatus(404)
  })

  test('"Not me" as the organiser only signs this browser out', async ({ client, assert }) => {
    const meetup = await newMeetup()
    const organiser = person(meetup, 'Ahmed Abdalla')

    await postAs(client, meetup, '/me/forget', 'Ahmed Abdalla')

    const after = await Attendee.findOrFail(organiser.id)
    assert.equal(after.claimToken, organiser.claimToken)
    assert.equal(after.originLabel, 'North Attleboro, MA')
  })

  test('get_meetup gives older meetups an organiser link', async ({ assert }) => {
    const meetup = await newMeetup()
    // As meetups made before organisers were claimed at creation.
    const organiser = person(meetup, 'Ahmed Abdalla')
    organiser.claimToken = null
    organiser.claimedAt = null
    await organiser.save()

    const state = await mcp('get_meetup', { meetup_id: meetup.id })

    const after = await Attendee.findOrFail(organiser.id)
    assert.isString(after.claimToken)
    assert.isTrue(state.organiser_link.endsWith(`/organiser/${after.claimToken}`))
  })
})
