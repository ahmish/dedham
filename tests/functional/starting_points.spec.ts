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

/**
 * The cookie value of a device that has claimed this attendee, claiming
 * them first if nobody has (as tapping their name would).
 */
async function claimedAs(attendeeId: string) {
  const attendee = await Attendee.findOrFail(attendeeId)
  if (!attendee.claimToken) {
    attendee.claimToken = `test-token-${attendee.id}`
    await attendee.save()
  }
  return `${attendee.id}.${attendee.claimToken}`
}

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
    const claimed = await Attendee.findOrFail(sara.id)
    assert.isString(claimed.claimToken)
    assert.equal(response.cookie(cookieFor(meetup))?.value, `${sara.id}.${claimed.claimToken}`)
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
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Sara Khan').id))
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
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Sara Khan').id))

    response.assertTextIncludes('Where are you coming from?')
    response.assertTextIncludes('Use my current location')
    response.assertTextIncludes('Waiting for you, Ahmed and Dev.')
  })
})

test.group('Claiming a name', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  const tap = (client: any, meetup: Meetup, attendeeId: string) =>
    client
      .post(`/m/${meetup.linkToken}/me`)
      .form({ attendee_id: attendeeId })
      .withCsrfToken()
      .redirects(0)

  test('a name someone else has claimed cannot be claimed again', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')
    await tap(client, meetup, sara.id)
    const claimed = await Attendee.findOrFail(sara.id)
    const firstClaim = claimed.claimToken

    const second = await tap(client, meetup, sara.id)

    assert.isUndefined(second.cookie(cookieFor(meetup))?.value)
    second.assertFlashMessage(
      'claimError',
      'Someone has already responded as Sara Khan. Tap your own name.'
    )
    const after = await Attendee.findOrFail(sara.id)
    assert.equal(after.claimToken, firstClaim)
  })

  test('a claimed name is no longer offered to anyone else', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    await tap(client, meetup, person(meetup, 'Sara Khan').id)

    const page = await client.get(`/m/${meetup.linkToken}`)

    assert.notInclude(page.text(), `I'm Sara Khan`)
    page.assertTextIncludes(`I'm Dev Patel`)
    page.assertTextIncludes('Responding…')
  })

  test('someone who has responded cannot be claimed, so their place stays private', async ({
    client,
    assert,
  }) => {
    const meetup = await createMeetup({
      intent: 'coffee',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }],
      time: { timezone: 'America/New_York', start: '2026-12-01T16:00:00-05:00' },
      organiserStartingPoint: {
        place: { lat: 41.9837, lng: -71.3495, label: 'North Attleboro, MA' },
        travelMode: 'driving',
      },
    })

    const response = await tap(client, meetup, person(meetup, 'Ahmed Abdalla').id)

    assert.isUndefined(response.cookie(cookieFor(meetup))?.value)
    const page = await client.get(`/m/${meetup.linkToken}`)
    assert.notInclude(page.text(), 'North Attleboro')
  })

  test('a device that is already someone cannot also claim another name', async ({
    client,
    assert,
  }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')
    const dev = person(meetup, 'Dev Patel')

    const response = await client
      .post(`/m/${meetup.linkToken}/me`)
      .form({ attendee_id: dev.id })
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(sara.id))
      .withCsrfToken()
      .redirects(0)

    response.assertFlashMessage(
      'claimError',
      'You\'re Sara Khan on this device. Tap "Not Sara?" first.'
    )
    const devAfter = await Attendee.findOrFail(dev.id)
    assert.isNull(devAfter.claimToken)
  })

  test('a cookie for a claim that was released no longer counts', async ({ client }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')
    const staleCookie = `${sara.id}.a-token-from-an-old-claim`

    const response = await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ travel_mode: 'walking', place_id: 'fake-somerville' })
      .withEncryptedCookie(cookieFor(meetup), staleCookie)
      .withCsrfToken()
      .redirects(0)

    response.assertStatus(403)
  })
})

test.group('Not me', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('resets that person to not responded and frees their name', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')
    const cookie = await claimedAs(sara.id)
    await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ travel_mode: 'walking', place_id: 'fake-somerville' })
      .withEncryptedCookie(cookieFor(meetup), cookie)
      .withCsrfToken()
      .redirects(0)

    await client
      .post(`/m/${meetup.linkToken}/me/forget`)
      .withEncryptedCookie(cookieFor(meetup), cookie)
      .withCsrfToken()
      .redirects(0)

    const reset = await Attendee.findOrFail(sara.id)
    assert.equal(reset.state, 'invited')
    assert.isNull(reset.claimToken)
    assert.isNull(reset.originLabel)
    assert.isNull(reset.originLat)
    assert.isNull(reset.travelMode)
    assert.isNull(reset.respondedAt)

    const status = await client.get(`/m/${meetup.linkToken}/status`)
    assert.include(status.body().waiting_on, 'Sara Khan')
    const page = await client.get(`/m/${meetup.linkToken}`)
    page.assertTextIncludes(`I'm Sara Khan`)
  })

  test('after Not me, the real person can claim the name', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')
    const wrongDevice = await claimedAs(sara.id)
    await client
      .post(`/m/${meetup.linkToken}/me/forget`)
      .withEncryptedCookie(cookieFor(meetup), wrongDevice)
      .withCsrfToken()
      .redirects(0)

    const response = await client
      .post(`/m/${meetup.linkToken}/me`)
      .form({ attendee_id: sara.id })
      .withCsrfToken()
      .redirects(0)

    assert.match(response.cookie(cookieFor(meetup))?.value ?? '', new RegExp(`^${sara.id}\\.`))
  })

  test('only the device that claimed a name can release it', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')
    await claimedAs(sara.id)

    await client
      .post(`/m/${meetup.linkToken}/me/forget`)
      .withEncryptedCookie(cookieFor(meetup), `${sara.id}.someone-elses-guess`)
      .withCsrfToken()
      .redirects(0)

    const stillClaimed = await Attendee.findOrFail(sara.id)
    assert.isNotNull(stillClaimed.claimToken)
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
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(sara.id))
      .withCsrfToken()
      .redirects(0)

    const saved = await Attendee.findOrFail(sara.id)
    assert.equal(saved.state, 'responded')
    assert.equal(saved.originLabel, 'Cambridge, MA')
    assert.equal(saved.travelMode, 'transit')

    const sarasPage = await client
      .get(`/m/${meetup.linkToken}`)
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(sara.id))
    sarasPage.assertTextIncludes('Coming from <strong>Cambridge, MA, by transit</strong>')

    const devsPage = await client
      .get(`/m/${meetup.linkToken}`)
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Dev Patel').id))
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
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(dev.id))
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
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Sara Khan').id))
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
        .withEncryptedCookie(cookieFor(meetup), await claimedAs(sara.id))
        .withCsrfToken()
        .redirects(0)

      const saved = await Attendee.findOrFail(sara.id)
      assert.equal(saved.travelMode, travelMode)
      const page = await client
        .get(`/m/${meetup.linkToken}`)
        .withEncryptedCookie(cookieFor(meetup), await claimedAs(sara.id))
      page.assertTextIncludes(words)
    })

  test('searching "Somerville MA" suggests Somerville', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const response = await client
      .get(`/m/${meetup.linkToken}/places?q=${encodeURIComponent('Somerville MA')}&session=s1`)
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Sara Khan').id))

    assert.deepEqual(response.body().suggestions, [
      { placeId: 'fake-somerville', mainText: 'Somerville', secondaryText: 'MA, USA' },
    ])
  })

  test('a search with no matches answers with an empty list', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const response = await client
      .get(`/m/${meetup.linkToken}/places?q=Atlantis&session=s1`)
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Sara Khan').id))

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
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(sara.id))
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
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(sara.id))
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
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(sara.id))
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
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(sara.id))

    page.assertTextIncludes('data-saved-place="Somerville, MA"')
    assert.match(page.text(), /value="walking"[^>]*checked/)
  })

  test('the saved place is never filled in for anyone else', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    await sarasSaved(client, meetup)

    const devsPage = await client
      .get(`/m/${meetup.linkToken}`)
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, 'Dev Patel').id))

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
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(sara.id))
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
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(sara.id))
      .withCsrfToken()
      .redirects(0)

    response.assertFlashMessage('geoError', 'Choose a place or use your current location.')
    const unchanged = await Attendee.findOrFail(sara.id)
    assert.equal(unchanged.state, 'invited')
  })
})

test.group('The people section on its own (swapped in place by the page)', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('the page can ask for just the people section', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const response = await client.get(`/m/${meetup.linkToken}`).header('x-fragment', 'people')

    response.assertStatus(200)
    assert.notInclude(response.text(), '<html')
    response.assertTextIncludes("Who's coming")
    response.assertTextIncludes("I'm Sara Khan")
  })

  test('tapping a name answers with your open row, and claims it', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')

    const response = await client
      .post(`/m/${meetup.linkToken}/me`)
      .header('x-fragment', 'people')
      .form({ attendee_id: sara.id })
      .withCsrfToken()

    response.assertStatus(200)
    assert.notInclude(response.text(), '<html')
    response.assertTextIncludes('Where are you coming from?')
    response.assertTextIncludes('meetup__drawer is-open')
    const claimed = await Attendee.findOrFail(sara.id)
    assert.equal(response.cookie(cookieFor(meetup))?.value, `${sara.id}.${claimed.claimToken}`)
  })

  test('a refused claim answers with the reason, and claims nothing', async ({
    client,
    assert,
  }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')
    await claimedAs(sara.id)

    const response = await client
      .post(`/m/${meetup.linkToken}/me`)
      .header('x-fragment', 'people')
      .form({ attendee_id: sara.id })
      .withCsrfToken()

    response.assertStatus(200)
    response.assertTextIncludes('Someone has already responded as Sara Khan. Tap your own name.')
    assert.isUndefined(response.cookie(cookieFor(meetup))?.value)
  })

  test('Not me answers with the list, everyone offered again', async ({ client }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')

    const response = await client
      .post(`/m/${meetup.linkToken}/me/forget`)
      .header('x-fragment', 'people')
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(sara.id))
      .withCsrfToken()

    response.assertTextIncludes("I'm Sara Khan")
    response.assertTextIncludes('Tap your name to respond.')
  })

  test('a problem saving keeps the form open with the message', async ({ client }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')

    const response = await client
      .post(`/m/${meetup.linkToken}/start`)
      .header('x-fragment', 'people')
      .form({ travel_mode: 'walking', place_id: 'fake-atlantis' })
      .withEncryptedCookie(cookieFor(meetup), await claimedAs(sara.id))
      .withCsrfToken()

    response.assertTextIncludes('Where are you coming from?')
    response.assertTextIncludes('We couldn&#x27;t find that place. Try another search.')
  })

  test('without the page script, a problem while changing returns to the open form', async ({
    client,
  }) => {
    const meetup = await demoMeetup()
    const sara = person(meetup, 'Sara Khan')
    const cookie = await claimedAs(sara.id)
    await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ travel_mode: 'walking', place_id: 'fake-somerville' })
      .withEncryptedCookie(cookieFor(meetup), cookie)
      .withCsrfToken()
      .redirects(0)

    const response = await client
      .post(`/m/${meetup.linkToken}/start`)
      .form({ travel_mode: 'walking', place_id: 'fake-atlantis' })
      .withEncryptedCookie(cookieFor(meetup), cookie)
      .withCsrfToken()
      .redirects(0)

    response.assertStatus(302)
    response.assertHeader('location', `/m/${meetup.linkToken}?change=1`)
  })
})

test.group('Waiting for everyone', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('the waiting list empties as people respond', async ({ client, assert }) => {
    const meetup = await demoMeetup()
    const respond = async (fullName: string, placeId: string) =>
      client
        .post(`/m/${meetup.linkToken}/start`)
        .form({ travel_mode: 'driving', place_id: placeId })
        .withEncryptedCookie(cookieFor(meetup), await claimedAs(person(meetup, fullName).id))
        .withCsrfToken()
        .redirects(0)

    await respond('Ahmed Abdalla', 'fake-north-attleboro')
    await respond('Sara Khan', 'fake-kendall-square')

    let status = await client.get(`/m/${meetup.linkToken}/status`)
    assert.deepEqual(status.body(), {
      waiting_on: ['Dev Patel'],
      everyone_in: false,
      presence: ['responded', 'responded', 'open'],
    })
    const halfway = await client.get(`/m/${meetup.linkToken}`)
    halfway.assertTextIncludes('Waiting for Dev.')

    await respond('Dev Patel', 'fake-providence')

    status = await client.get(`/m/${meetup.linkToken}/status`)
    assert.deepEqual(status.body(), {
      waiting_on: [],
      everyone_in: true,
      presence: ['responded', 'responded', 'responded'],
    })
    const done = await client.get(`/m/${meetup.linkToken}`)
    done.assertTextIncludes('s in.</strong>')
  })
})
