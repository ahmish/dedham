import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import Attendee from '#models/attendee'
import type Meetup from '#models/meetup'
import { createMeetup } from '#services/meetup_service'

async function demoMeetup() {
  return createMeetup({
    intent: 'coffee',
    organiserName: 'Ahmed Abdalla',
    invitees: [{ fullName: 'Sara Khan' }, { fullName: 'Dev Patel' }],
    time: { timezone: 'America/New_York', start: '2026-12-01T16:00:00-05:00' },
  })
}

function person(meetup: Meetup, fullName: string) {
  return meetup.attendees.find((attendee) => attendee.fullName === fullName)!
}

const cookieFor = (meetup: Meetup) => `me_${meetup.id}`

test.group('Picking who you are', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('a first visit asks which attendee you are', async ({ client }) => {
    const meetup = await demoMeetup()
    const response = await client.get(`/m/${meetup.linkToken}`)

    response.assertStatus(200)
    response.assertTextIncludes('Tap your name to respond.')
    response.assertTextIncludes('Sara Khan')
  })

  test('tapping your name remembers you on this device', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')

    const response = await client
      .post(`/m/${meetup.linkToken}/me`)
      .form({ attendee_id: sara.id })
      .withCsrfToken()
      .redirects(0)

    response.assertStatus(302)
    assert.equal(response.cookie(cookieFor(meetup))?.value, sara.id)
  })

  test('you can only pick someone invited to this meetup', async ({ client }) => {
    const meetup = await demoMeetup()
    const other = await demoMeetup()

    const response = await client
      .post(`/m/${meetup.linkToken}/me`)
      .form({ attendee_id: person(other, 'Sara Khan').id })
      .withCsrfToken()
      .redirects(0)

    response.assertStatus(400)
  })

  test('the starting-point form opens inside your own row of the list', async ({
    client,
    assert,
  }) => {
    const meetup = await demoMeetup()
    const response = await client
      .get(`/m/${meetup.linkToken}`)
      .withEncryptedCookie(cookieFor(meetup), person(meetup, 'Sara Khan').id)
    const html = response.text()

    const myRow = html.slice(html.indexOf('meetup__person--me'))
    const myRowEnd = myRow.indexOf('</li>')
    assert.isAbove(myRowEnd, 0)
    assert.include(myRow.slice(0, myRowEnd), 'Sara Khan')
    assert.include(myRow.slice(0, myRowEnd), 'name="travel_mode"')
    assert.equal(html.split('name="travel_mode"').length - 1, 4, 'one form, four travel modes')
  })

  test('once picked, the page asks where you are coming from', async ({ client }) => {
    const meetup = await demoMeetup()
    const response = await client
      .get(`/m/${meetup.linkToken}`)
      .withEncryptedCookie(cookieFor(meetup), person(meetup, 'Sara Khan').id)

    response.assertTextIncludes('Where are you coming from?')
    response.assertTextIncludes('Use my current location')
    response.assertTextIncludes('Waiting for you, Ahmed and Dev.')
  })
})

test.group('Saying where you are coming from', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('a chosen address is saved, town level, and shown only to its owner', async ({
    client,
    assert,
  }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')

    await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ travel_mode: 'transit', place_id: 'fake-kendall-square', session_token: 's1' })
      .withEncryptedCookie(cookieFor(meetup), sara.id)
      .withCsrfToken()
      .redirects(0)

    const saved = await Attendee.findOrFail(sara.id)
    assert.equal(saved.state, 'responded')
    assert.equal(saved.originLabel, 'Cambridge, MA')
    assert.equal(saved.travelMode, 'transit')

    const sarasPage = await client
      .get(`/m/${meetup.linkToken}`)
      .withEncryptedCookie(cookieFor(meetup), sara.id)
    sarasPage.assertTextIncludes('Coming from <strong>Cambridge, MA, by transit</strong>')

    const devsPage = await client
      .get(`/m/${meetup.linkToken}`)
      .withEncryptedCookie(cookieFor(meetup), person(meetup, 'Dev Patel').id)
    assert.notInclude(devsPage.text(), 'Cambridge')

    const strangersPage = await client.get(`/m/${meetup.linkToken}`)
    assert.notInclude(strangersPage.text(), 'Cambridge')
  })

  test('the current location is saved with a town label', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const dev = person(meetup, 'Dev Patel')

    await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ travel_mode: 'driving', lat: '41.83', lng: '-71.41' })
      .withEncryptedCookie(cookieFor(meetup), dev.id)
      .withCsrfToken()
      .redirects(0)

    const saved = await Attendee.findOrFail(dev.id)
    assert.equal(saved.originLabel, 'Providence, RI')
    assert.closeTo(saved.originLat!, 41.83, 0.0001)
  })

  test('someone who has not picked their name cannot save a starting point', async ({ client }) => {
    const meetup = await demoMeetup()
    const response = await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ travel_mode: 'driving', place_id: 'fake-providence' })
      .withCsrfToken()
      .redirects(0)

    response.assertStatus(403)
  })

  test('address suggestions are only for someone who has picked their name', async ({
    client,
    assert,
  }) => {
    const meetup = await demoMeetup()

    const anonymous = await client.get(`/m/${meetup.linkToken}/places?q=kendall`)
    anonymous.assertStatus(403)

    const response = await client
      .get(`/m/${meetup.linkToken}/places?q=kendall&session=s1`)
      .withEncryptedCookie(cookieFor(meetup), person(meetup, 'Sara Khan').id)
    response.assertStatus(200)
    assert.deepEqual(
      response.body().suggestions.map((s: { mainText: string }) => s.mainText),
      ['Kendall Square']
    )
  })
})

test.group('Saying where you are coming from | each way of getting there', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('{travel_mode} from {place_id} is saved as "{words}"')
    .with([
      { travel_mode: 'driving', place_id: 'fake-providence', words: 'Providence, RI, by car' },
      {
        travel_mode: 'transit',
        place_id: 'fake-kendall-square',
        words: 'Cambridge, MA, by transit',
      },
      { travel_mode: 'walking', place_id: 'fake-somerville', words: 'Somerville, MA, on foot' },
      { travel_mode: 'cycling', place_id: 'fake-somerville', words: 'Somerville, MA, by bike' },
    ])
    .run(async ({ client, assert }, { travel_mode: travelMode, place_id: placeId, words }) => {
      const meetup = await demoMeetup()
      const sara = person(meetup, 'Sara Khan')

      await client
        .post(`/m/${meetup.linkToken}/start`)
        .form({ travel_mode: travelMode, place_id: placeId, session_token: 's1' })
        .withEncryptedCookie(cookieFor(meetup), sara.id)
        .withCsrfToken()
        .redirects(0)

      const saved = await Attendee.findOrFail(sara.id)
      assert.equal(saved.travelMode, travelMode)
      const page = await client
        .get(`/m/${meetup.linkToken}`)
        .withEncryptedCookie(cookieFor(meetup), sara.id)
      page.assertTextIncludes(words)
    })

  test('searching "Somerville MA" suggests Somerville', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const response = await client
      .get(`/m/${meetup.linkToken}/places?q=${encodeURIComponent('Somerville MA')}&session=s1`)
      .withEncryptedCookie(cookieFor(meetup), person(meetup, 'Sara Khan').id)

    assert.deepEqual(response.body().suggestions, [
      { placeId: 'fake-somerville', mainText: 'Somerville', secondaryText: 'MA, USA' },
    ])
  })

  test('a search with no matches answers with an empty list', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const response = await client
      .get(`/m/${meetup.linkToken}/places?q=Atlantis&session=s1`)
      .withEncryptedCookie(cookieFor(meetup), person(meetup, 'Sara Khan').id)

    response.assertStatus(200)
    assert.deepEqual(response.body().suggestions, [])
  })

  test('a travel mode spelled as its label ("walk") is refused, and nothing is saved', async ({
    client,
    assert,
  }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')

    await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ travel_mode: 'walk', place_id: 'fake-somerville' })
      .withEncryptedCookie(cookieFor(meetup), sara.id)
      .withCsrfToken()
      .redirects(0)

    const saved = await Attendee.findOrFail(sara.id)
    assert.equal(saved.state, 'invited')
    assert.isNull(saved.originLabel)
  })

  test('a place id that does not exist is explained, and nothing is saved', async ({
    client,
    assert,
  }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')

    const response = await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ travel_mode: 'walking', place_id: 'fake-atlantis' })
      .withEncryptedCookie(cookieFor(meetup), sara.id)
      .withCsrfToken()
      .redirects(0)

    response.assertFlashMessage('geoError', "We couldn't find that place. Try another search.")
    const saved = await Attendee.findOrFail(sara.id)
    assert.equal(saved.state, 'invited')
  })
})

test.group('Changing where you are coming from', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  async function sarasSaved(client: any, meetup: Meetup) {
    const sara = person(meetup, 'Sara Khan')
    await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ travel_mode: 'walking', place_id: 'fake-somerville' })
      .withEncryptedCookie(cookieFor(meetup), sara.id)
      .withCsrfToken()
      .redirects(0)
    return sara
  }

  test('the Change form is filled in with the saved place and travel mode', async ({
    client,
    assert,
  }) => {
    const meetup = await demoMeetup()
    const sara = await sarasSaved(client, meetup)

    const page = await client
      .get(`/m/${meetup.linkToken}?change=1`)
      .withEncryptedCookie(cookieFor(meetup), sara.id)

    page.assertTextIncludes('data-saved-place="Somerville, MA"')
    assert.match(page.text(), /value="walking"[^>]*checked/)
  })

  test('the saved place is never filled in for anyone else', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    await sarasSaved(client, meetup)

    const devsPage = await client
      .get(`/m/${meetup.linkToken}`)
      .withEncryptedCookie(cookieFor(meetup), person(meetup, 'Dev Patel').id)

    devsPage.assertTextIncludes('Where are you coming from?')
    assert.notInclude(devsPage.text(), 'Somerville')
  })

  test('keeping the saved place changes only the travel mode', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const sara = await sarasSaved(client, meetup)
    const before = await Attendee.findOrFail(sara.id)

    await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ travel_mode: 'cycling', keep_saved_place: '1' })
      .withEncryptedCookie(cookieFor(meetup), sara.id)
      .withCsrfToken()
      .redirects(0)

    const after = await Attendee.findOrFail(sara.id)
    assert.equal(after.travelMode, 'cycling')
    assert.equal(after.originLabel, 'Somerville, MA')
    assert.equal(after.originLat, before.originLat)
    assert.equal(after.originLng, before.originLng)
  })

  test('"keep the saved place" with nothing saved asks for a place', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')

    const response = await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ travel_mode: 'walking', keep_saved_place: '1' })
      .withEncryptedCookie(cookieFor(meetup), sara.id)
      .withCsrfToken()
      .redirects(0)

    response.assertFlashMessage('geoError', 'Choose a place or use your current location.')
    const unchanged = await Attendee.findOrFail(sara.id)
    assert.equal(unchanged.state, 'invited')
  })
})

test.group('Waiting for everyone', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('the waiting list empties as people respond', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const respond = (fullName: string, placeId: string) =>
      client
        .post(`/m/${meetup.linkToken}/start`)
        .form({ travel_mode: 'driving', place_id: placeId })
        .withEncryptedCookie(cookieFor(meetup), person(meetup, fullName).id)
        .withCsrfToken()
        .redirects(0)

    await respond('Ahmed Abdalla', 'fake-north-attleboro')
    await respond('Sara Khan', 'fake-kendall-square')

    let status = await client.get(`/m/${meetup.linkToken}/status`)
    assert.deepEqual(status.body(), { waiting_on: ['Dev Patel'], everyone_in: false })
    const halfway = await client.get(`/m/${meetup.linkToken}`)
    halfway.assertTextIncludes('Waiting for Dev.')

    await respond('Dev Patel', 'fake-providence')

    status = await client.get(`/m/${meetup.linkToken}/status`)
    assert.deepEqual(status.body(), { waiting_on: [], everyone_in: true })
    const done = await client.get(`/m/${meetup.linkToken}`)
    done.assertTextIncludes('s in.</strong>')
  })
})
