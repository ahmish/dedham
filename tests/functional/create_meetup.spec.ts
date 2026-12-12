import { DateTime } from 'luxon'
import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import type { ApiClient } from '@japa/api-client'
import Attendee from '#models/attendee'
import Meetup from '#models/meetup'

/**
 * Creating a meetup on the web (/create), without an assistant. The browser
 * that creates it becomes the organiser.
 */

const nextWeek = (hour: number, zone = 'America/New_York') =>
  DateTime.now()
    .setZone(zone)
    .plus({ weeks: 1 })
    .set({ hour, minute: 0 })
    .toFormat("yyyy-MM-dd'T'HH:mm")

const valid = {
  intent: 'lunch',
  organiser_name: 'Ahmed Abdalla',
  invitees: ['Sara Khan', 'Dev Patel', ''],
  time_mode: 'start',
  start: nextWeek(12),
  timezone: 'America/New_York',
}

function create(client: ApiClient, form: Record<string, unknown>) {
  return client.post('/create').form(form).withCsrfToken().redirects(0)
}

async function onlyMeetup() {
  return Meetup.query().preload('attendees').firstOrFail()
}

async function meetupCount() {
  const row = await Meetup.query().count('* as total').first()
  return Number(row?.$extras.total)
}

test.group('Plan a meetup on the web | the form', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('asks what it is, who is invited and when', async ({ client }) => {
    const response = await client.get('/create')

    response.assertStatus(200)
    response.assertTextIncludes('Plan a meetup')
    response.assertTextIncludes('What is it?')
    response.assertTextIncludes('Your name')
    response.assertTextIncludes("Who's invited?")
    response.assertTextIncludes('A set time')
    response.assertTextIncludes('A rough window')
    response.assertTextIncludes('Create meetup')
  })
})

test.group('Plan a meetup on the web | creating it', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('creates the meetup with the host as organiser and the named guests', async ({
    client,
    assert,
  }) => {
    const response = await create(client, valid)

    const meetup = await onlyMeetup()
    response.assertStatus(302)
    response.assertHeader('location', `/m/${meetup.linkToken}?created=1`)
    assert.equal(meetup.title, 'Lunch with Ahmed, Sara and Dev')
    assert.equal(meetup.intent, 'lunch')
    assert.equal(meetup.timezone, 'America/New_York')
    assert.equal(
      meetup.startAt!.setZone('America/New_York').toFormat("yyyy-MM-dd'T'HH:mm"),
      valid.start
    )
    assert.deepEqual(
      meetup.attendees.map((a) => [a.fullName, a.role]),
      [
        ['Ahmed Abdalla', 'organiser'],
        ['Sara Khan', 'guest'],
        ['Dev Patel', 'guest'],
      ]
    )
  })

  test('this browser is the organiser straight away', async ({ client, assert }) => {
    const response = await create(client, valid)

    const meetup = await onlyMeetup()
    const organiser = meetup.attendees.find((a) => a.role === 'organiser')!
    assert.isString(organiser.claimToken)
    const cookie = response.cookie(`me_${meetup.id}`)?.value
    assert.equal(cookie, `${organiser.id}.${organiser.claimToken}`)

    const page = await client
      .get(`/m/${meetup.linkToken}?created=1`)
      .withEncryptedCookie(`me_${meetup.id}`, cookie)
    page.assertTextIncludes('Your meetup is ready. Share this link')
    page.assertTextIncludes(`/m/${meetup.linkToken}`)
    page.assertTextIncludes('Where are you coming from?')
  })

  test("the organiser's name can't be taken by anyone else, even much later", async ({
    client,
    assert,
  }) => {
    await create(client, valid)
    const meetup = await onlyMeetup()
    const organiser = meetup.attendees.find((a) => a.role === 'organiser')!
    // Long past the 10 minutes a guest's claim is held for.
    organiser.claimedAt = DateTime.now().minus({ hours: 3 })
    await organiser.save()

    const stranger = await client
      .post(`/m/${meetup.linkToken}/me`)
      .form({ attendee_id: organiser.id })
      .withCsrfToken()
      .redirects(0)

    assert.isUndefined(stranger.cookie(`me_${meetup.id}`)?.value)
    const after = await Attendee.findOrFail(organiser.id)
    assert.equal(after.claimToken, organiser.claimToken)
    const page = await client.get(`/m/${meetup.linkToken}`)
    assert.notInclude(page.text(), "I'm Ahmed Abdalla")
  })

  test('takes a rough window, a title and a kind of place', async ({ client, assert }) => {
    await create(client, {
      ...valid,
      intent: 'other',
      title: 'Walk around Fresh Pond',
      venue_preference: 'Somewhere with parking',
      time_mode: 'window',
      start: '',
      window_earliest: nextWeek(14),
      window_latest: nextWeek(17),
    })

    const meetup = await onlyMeetup()
    assert.equal(meetup.title, 'Walk around Fresh Pond')
    assert.equal(meetup.venuePreference, 'Somewhere with parking')
    assert.isNull(meetup.startAt)
    assert.equal(meetup.windowStart!.setZone('America/New_York').hour, 14)
    assert.equal(meetup.windowEnd!.setZone('America/New_York').hour, 17)
  })

  test("uses the browser's time zone", async ({ client, assert }) => {
    await create(client, {
      ...valid,
      timezone: 'America/Los_Angeles',
      start: nextWeek(9, 'America/Los_Angeles'),
    })

    const meetup = await onlyMeetup()
    assert.equal(meetup.timezone, 'America/Los_Angeles')
    assert.equal(meetup.startAt!.setZone('America/Los_Angeles').hour, 9)
  })

  test('falls back to Eastern time when the browser sends none or a made-up one', async ({
    client,
    assert,
  }) => {
    await create(client, { ...valid, timezone: 'Mars/Olympus' })
    const meetup = await onlyMeetup()
    assert.equal(meetup.timezone, 'America/New_York')
  })
})

test.group('Plan a meetup on the web | problems', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('{case} is explained next to the field, and nothing is created')
    .with([
      { case: 'no name', form: { organiser_name: '' }, message: 'Add your name.' },
      {
        case: 'nobody invited',
        form: { invitees: ['', ''] },
        message: 'Add at least one person to invite.',
      },
      { case: 'no time', form: { start: '' }, message: 'Pick a day and time.' },
      {
        case: 'a time that has passed',
        form: { start: DateTime.now().minus({ days: 1 }).toFormat("yyyy-MM-dd'T'HH:mm") },
        message: 'Pick a time that hasn’t passed.',
      },
      {
        case: 'a window that ends before it starts',
        form: {
          time_mode: 'window',
          window_earliest: nextWeek(17),
          window_latest: nextWeek(14),
        },
        message: 'The window has to end after it starts.',
      },
      {
        case: 'an unknown kind',
        form: { intent: 'skydiving' },
        message: 'Pick what kind of meetup it is.',
      },
    ])
    .run(async ({ client, assert }, { form, message }) => {
      const response = await create(client, { ...valid, ...form })

      response.assertStatus(422)
      assert.include(response.text().replaceAll('&#x27;', "'"), message)
      assert.equal(await meetupCount(), 0)
    })

  test('what was typed is kept after a problem', async ({ client }) => {
    const response = await create(client, { ...valid, start: '', venue_preference: 'Italian' })

    response.assertTextIncludes('value="Ahmed Abdalla"')
    response.assertTextIncludes('value="Sara Khan"')
    response.assertTextIncludes('value="Dev Patel"')
    response.assertTextIncludes('value="Italian"')
    response.assertTextIncludes('value="lunch" checked')
  })

  test('text typed into the form comes back escaped', async ({ client, assert }) => {
    const response = await create(client, {
      ...valid,
      start: '',
      organiser_name: '"><script>alert(1)</script>',
    })

    assert.notInclude(response.text(), '<script>alert(1)</script>')
  })
})
