import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import type { Page } from 'playwright'
import env from '#start/env'
import Attendee from '#models/attendee'
import type Meetup from '#models/meetup'
import { createMeetup } from '#services/meetup_service'

/**
 * The shared page in a real browser: picking who you are, then a travel
 * mode and a starting point by search or current location. Maps calls
 * go to the fake provider (GEO_PROVIDER=fake in .env.test).
 */

async function demoMeetup() {
  return createMeetup({
    intent: 'coffee',
    organiserName: 'Ahmed Abdalla',
    invitees: [{ fullName: 'Sara Khan' }, { fullName: 'Dev Patel' }],
    time: { timezone: 'America/New_York', start: '2026-12-01T16:00:00-05:00' },
  })
}

function attendee(meetup: Meetup, fullName: string) {
  return meetup.attendees.find((a) => a.fullName === fullName)!
}

/** Open the link and tap "Sara Khan". */
async function openAsSara(visit: (url: string) => Promise<Page>, meetup: Meetup) {
  const page = await visit(`/m/${meetup.linkToken}`)
  await page.getByRole('button', { name: "I'm Sara Khan" }).click()
  await page.getByRole('heading', { name: 'Where are you coming from?' }).waitFor()
  return page
}

const search = (page: Page) => page.getByRole('searchbox', { name: 'Search a town or address' })
const suggestions = (page: Page) => page.locator('.meetup__suggestions li button')
const saveButton = (page: Page) => page.getByRole('button', { name: 'Save' })
/** Your own row once saved: "Coming from Somerville, MA, on foot. Change" */
const saved = (page: Page) => page.locator('p.meetup__mine')
const waitForSaved = (page: Page) => saved(page).waitFor()

async function searchAndChoose(page: Page, query: string, choice: string) {
  await search(page).fill(query)
  await suggestions(page).filter({ hasText: choice }).first().click()
}

test.group('Starting point | search', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('{label}: choosing a searched place saves it "{words}"')
    .with([
      { label: 'Car', mode: 'driving', query: 'Providence', words: 'Providence, RI, by car' },
      { label: 'Transit', mode: 'transit', query: 'Kendall', words: 'Cambridge, MA, by transit' },
      { label: 'Walk', mode: 'walking', query: 'Somerville MA', words: 'Somerville, MA, on foot' },
      { label: 'Bike', mode: 'cycling', query: 'Somerville', words: 'Somerville, MA, by bike' },
    ])
    .run(async ({ visit, assert }, { label, mode, query, words }) => {
      const meetup = await demoMeetup()
      const page = await openAsSara(visit, meetup)

      await page.getByLabel(label, { exact: true }).check()
      await searchAndChoose(page, query, query.split(' ')[0])
      await saveButton(page).click()

      await waitForSaved(page)
      assert.include(await saved(page).innerText(), words)
      const sara = await Attendee.findOrFail(attendee(meetup, 'Sara Khan').id)
      assert.equal(sara.travelMode, mode)
      assert.equal(sara.state, 'responded')
    })

  test('a search with no matches says so instead of showing nothing', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)

    await page.getByLabel('Walk', { exact: true }).check()
    await search(page).fill('Atlantis')

    const message = page.getByRole('alert')
    await message.waitFor()
    assert.include(await message.innerText(), 'No places match "Atlantis"')
    assert.equal(await suggestions(page).count(), 0)
    assert.isTrue(await saveButton(page).isDisabled())
  })

  test('Save stays off until both a travel mode and a place are chosen', async ({
    visit,
    assert,
  }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)
    assert.isTrue(await saveButton(page).isDisabled())

    await searchAndChoose(page, 'Somerville', 'Somerville')
    assert.isTrue(await saveButton(page).isDisabled(), 'place but no travel mode')

    await page.getByLabel('Walk', { exact: true }).check()
    assert.isFalse(await saveButton(page).isDisabled())
  })

  test('editing the search after choosing a place drops that choice', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)

    await page.getByLabel('Walk', { exact: true }).check()
    await searchAndChoose(page, 'Somerville', 'Somerville')
    assert.isFalse(await saveButton(page).isDisabled())

    await search(page).fill('Provid')
    assert.isTrue(await saveButton(page).isDisabled())
    assert.isFalse(await page.locator('.meetup__chosen').isVisible())
  })

  test('a slow answer for an earlier search does not replace a newer one', async ({
    visit,
    assert,
  }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)

    // Hold back the answer for "Prov" until "Somerville" has been answered.
    let releaseFirst!: () => void
    const firstHeld = new Promise<void>((resolve) => (releaseFirst = resolve))
    await page.route('**/places?q=Prov&*', async (route) => {
      await firstHeld
      await route.continue()
    })

    await search(page).fill('Prov')
    await page.waitForRequest('**/places?q=Prov&*')
    await search(page).fill('Somerville')
    await suggestions(page).filter({ hasText: 'Somerville' }).first().waitFor()

    const lateAnswer = page.waitForResponse('**/places?q=Prov&*')
    releaseFirst()
    await lateAnswer
    await page.waitForTimeout(100)

    assert.deepEqual(await page.locator('.meetup__suggestion-main').allInnerTexts(), ['Somerville'])
  })
})

test.group('Starting point | current location', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('{label} from the current location saves the nearest town', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)
    await page.context().grantPermissions(['geolocation'])
    // Davis Square, Somerville
    await page.context().setGeolocation({ latitude: 42.3967, longitude: -71.1226 })

    await page.getByLabel('Walk', { exact: true }).check()
    await page.getByRole('button', { name: 'Use my current location' }).click()
    await page.getByText('Your current location').waitFor()
    await saveButton(page).click()

    await waitForSaved(page)
    assert.include(await saved(page).innerText(), 'Somerville, MA, on foot')
  }).with([{ label: 'Walking' }])

  test('a refused location request explains what to do instead', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)
    await page.context().clearPermissions()

    await page.getByRole('button', { name: 'Use my current location' }).click()

    const message = page.getByRole('alert')
    await message.waitFor()
    assert.include(await message.innerText(), "Couldn't get your location. Search instead.")
    assert.isTrue(await saveButton(page).isDisabled())
  })
})

test.group('Starting point | changing it', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  /** Sara saves walking from Somerville, then taps Change. */
  async function savedThenChange(visit: (url: string) => Promise<Page>, meetup: Meetup) {
    const page = await openAsSara(visit, meetup)
    await page.getByLabel('Walk', { exact: true }).check()
    await searchAndChoose(page, 'Somerville', 'Somerville')
    await saveButton(page).click()
    await waitForSaved(page)
    await page.getByRole('link', { name: 'Change' }).click()
    await page.getByRole('heading', { name: 'Where are you coming from?' }).waitFor()
    return page
  }

  test('Change starts from the saved travel mode and place', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await savedThenChange(visit, meetup)

    assert.isTrue(await page.getByLabel('Walk', { exact: true }).isChecked())
    assert.equal(await search(page).inputValue(), 'Somerville, MA')
    assert.equal(await page.locator('.meetup__chosen').innerText(), 'Somerville, MA')
    assert.isFalse(await saveButton(page).isDisabled(), 'can save without searching again')
  })

  test('changing only the travel mode keeps the saved place', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await savedThenChange(visit, meetup)
    const before = await Attendee.findOrFail(attendee(meetup, 'Sara Khan').id)

    await page.getByLabel('Bike', { exact: true }).check()
    await saveButton(page).click()
    await waitForSaved(page)

    assert.include(await saved(page).innerText(), 'Somerville, MA, by bike')
    const after = await Attendee.findOrFail(attendee(meetup, 'Sara Khan').id)
    assert.equal(after.travelMode, 'cycling')
    assert.equal(after.originLat, before.originLat)
    assert.equal(after.originLng, before.originLng)
  })

  test('saving again unchanged keeps everything as it was', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await savedThenChange(visit, meetup)

    await saveButton(page).click()
    await waitForSaved(page)

    assert.include(await saved(page).innerText(), 'Somerville, MA, on foot')
  })

  test('choosing another place replaces the saved one', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await savedThenChange(visit, meetup)

    await searchAndChoose(page, 'Kendall', 'Kendall')
    await saveButton(page).click()
    await waitForSaved(page)

    assert.include(await saved(page).innerText(), 'Cambridge, MA, on foot')
  })

  test('editing the pre-filled place means choosing a new one', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await savedThenChange(visit, meetup)

    await search(page).fill('Provid')
    assert.isTrue(await saveButton(page).isDisabled())
    assert.isFalse(await page.locator('.meetup__chosen').isVisible())
  })

  test('a refused location request leaves the saved place chosen', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await savedThenChange(visit, meetup)
    await page.context().clearPermissions()

    await page.getByRole('button', { name: 'Use my current location' }).click()
    await page.getByRole('alert').waitFor()

    assert.equal(await page.locator('.meetup__chosen').innerText(), 'Somerville, MA')
    assert.isFalse(await saveButton(page).isDisabled())
  })
})

/**
 * Two devices on the same link. What each one shows comes from the
 * server, so a claim or "Not me" on one appears on the other.
 */
test.group('Starting point | two devices', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  const baseUrl = `http://${env.get('HOST')}:${env.get('PORT')}`

  test('a name claimed on one device cannot be taken on another, until "Not me"', async ({
    visit,
    browser,
    assert,
  }) => {
    const meetup = await demoMeetup()
    const phone = await openAsSara(visit, meetup)
    await phone.getByLabel('Walk', { exact: true }).check()
    await searchAndChoose(phone, 'Somerville', 'Somerville')
    await saveButton(phone).click()
    await waitForSaved(phone)

    const laptopContext = await browser.newContext()
    const laptop = await laptopContext.newPage()
    await laptop.goto(`${baseUrl}/m/${meetup.linkToken}`)
    const saraRow = laptop.locator('.meetup__person', { hasText: 'Sara Khan' })
    assert.equal(await laptop.getByRole('button', { name: "I'm Sara Khan" }).count(), 0)
    assert.include(await saraRow.innerText(), 'Ready')
    assert.notInclude(await laptop.content(), 'Somerville')

    // The phone says it isn't Sara after all.
    await phone.getByRole('link', { name: 'Change' }).click()
    await phone.getByRole('button', { name: 'Not Sara?' }).click()
    await phone.getByRole('button', { name: "I'm Sara Khan" }).waitFor()

    // The laptop notices without anyone reloading it, and Sara is free again.
    await laptop.getByRole('button', { name: "I'm Sara Khan" }).waitFor({ timeout: 10_000 })
    assert.include(await saraRow.innerText(), "Hasn't responded yet")

    const sara = await Attendee.findOrFail(attendee(meetup, 'Sara Khan').id)
    assert.equal(sara.state, 'invited')
    assert.isNull(sara.originLabel)
    assert.isNull(sara.claimToken)
  })

  test('a name claimed but not yet answered shows as being answered elsewhere', async ({
    visit,
    browser,
    assert,
  }) => {
    const meetup = await demoMeetup()
    await openAsSara(visit, meetup)

    const laptopContext = await browser.newContext()
    const laptop = await laptopContext.newPage()
    await laptop.goto(`${baseUrl}/m/${meetup.linkToken}`)

    assert.equal(await laptop.getByRole('button', { name: "I'm Sara Khan" }).count(), 0)
    assert.include(
      await laptop.locator('.meetup__person', { hasText: 'Sara Khan' }).innerText(),
      'Responding…'
    )
    assert.equal(await laptop.getByRole('button', { name: "I'm Dev Patel" }).count(), 1)
  })
})

/**
 * The people section is swapped in place: tapping a name, Save, Change
 * and "Not me" never reload the page. A value set on `window` survives
 * only if the page was not reloaded.
 */
test.group('Meetup page | in place, without reloading', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  const baseUrl = `http://${env.get('HOST')}:${env.get('PORT')}`

  async function markPage(page: Page) {
    await page.evaluate(() => ((globalThis as any).__sameDocument = true))
    let loads = 0
    page.on('load', () => loads++)
    return {
      reloaded: async () =>
        loads > 0 || !(await page.evaluate(() => (globalThis as any).__sameDocument === true)),
    }
  }

  const myDrawer = (page: Page) => page.locator('.meetup__drawer')

  test('tapping your name opens your row in place', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await visit(`/m/${meetup.linkToken}`)
    const mark = await markPage(page)

    await page.getByRole('button', { name: "I'm Sara Khan" }).click()
    await page.getByRole('heading', { name: 'Where are you coming from?' }).waitFor()

    assert.isFalse(await mark.reloaded())
    assert.include(await myDrawer(page).getAttribute('class'), 'is-open')
    const row = page.locator('.meetup__person--me')
    assert.include(await row.innerText(), 'Sara Khan')
    assert.include(await row.innerText(), 'you')
    // The other names are no longer offered once you are someone.
    assert.equal(await page.getByRole('button', { name: "I'm Dev Patel" }).count(), 0)
  })

  test('Save, Change and Not me all stay on the same page', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await visit(`/m/${meetup.linkToken}`)
    const mark = await markPage(page)

    await page.getByRole('button', { name: "I'm Sara Khan" }).click()
    await page.getByLabel('Walk', { exact: true }).check()
    await searchAndChoose(page, 'Somerville', 'Somerville')
    await saveButton(page).click()
    await waitForSaved(page)
    assert.include(await saved(page).innerText(), 'Somerville, MA, on foot')

    await page.getByRole('link', { name: 'Change' }).click()
    await page.getByRole('heading', { name: 'Where are you coming from?' }).waitFor()
    assert.equal(await search(page).inputValue(), 'Somerville, MA')

    await page.getByRole('button', { name: 'Not Sara?' }).click()
    await page.getByRole('button', { name: "I'm Sara Khan" }).waitFor()
    assert.equal(await myDrawer(page).count(), 0)

    assert.isFalse(await mark.reloaded())
    assert.equal(new URL(page.url()).pathname, `/m/${meetup.linkToken}`)
  })

  test('a name taken on another device meanwhile is refused in place', async ({
    visit,
    browser,
    assert,
  }) => {
    const meetup = await demoMeetup()
    const page = await visit(`/m/${meetup.linkToken}`)
    const mark = await markPage(page)

    // Someone else claims Sara before this page taps her.
    const otherContext = await browser.newContext()
    const other = await otherContext.newPage()
    await other.goto(`${baseUrl}/m/${meetup.linkToken}`)
    await other.getByRole('button', { name: "I'm Sara Khan" }).click()
    await other.getByRole('heading', { name: 'Where are you coming from?' }).waitFor()

    await page.getByRole('button', { name: "I'm Sara Khan" }).click()

    const message = page.getByRole('alert')
    await message.waitFor()
    assert.include(await message.innerText(), 'Someone has already responded as Sara Khan')
    assert.include(
      await page.locator('.meetup__person', { hasText: 'Sara Khan' }).innerText(),
      'Responding…'
    )
    assert.isFalse(await mark.reloaded())
  })

  test('without JavaScript, the same steps work as page loads', async ({ browser, assert }) => {
    const meetup = await demoMeetup()
    const context = await browser.newContext({ javaScriptEnabled: false })
    const page = await context.newPage()
    await page.goto(`${baseUrl}/m/${meetup.linkToken}`)

    await page.getByRole('button', { name: "I'm Sara Khan" }).click()
    await page.getByRole('heading', { name: 'Where are you coming from?' }).waitFor()
    assert.include(await page.locator('.meetup__person--me').innerText(), 'Sara Khan')

    await page.getByRole('button', { name: 'Not Sara?' }).click()
    await page.getByRole('button', { name: "I'm Sara Khan" }).waitFor()
    const sara = await Attendee.findOrFail(attendee(meetup, 'Sara Khan').id)
    assert.isNull(sara.claimToken)
  })
})
