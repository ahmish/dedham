import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import type { Page } from 'playwright'
import env from '#start/env'
import Attendee from '#models/attendee'
import type Meetup from '#models/meetup'
import { createMeetup } from '#services/meetup_service'

/**
 * The shared page in a real browser: picking who you are, then a starting
 * point by search or current location (every trip is timed by car for now). Maps calls
 * go to the fake provider (GEO_PROVIDER=fake in .env.test).
 */

async function demoMeetup() {
  return createMeetup({
    intent: 'coffee',
    organiserName: 'Ahmed Abdalla',
    invitees: [{ fullName: 'Sara Khan' }, { fullName: 'Dev Patel' }],
    time: { timezone: 'America/New_York', start: '2037-12-01T16:00:00-05:00' },
  })
}

function attendee(meetup: Meetup, fullName: string) {
  return meetup.attendees.find((a) => a.fullName === fullName)!
}

/** Open the link and tap "Sara Khan". */
async function openAsSara(visit: (url: string) => Promise<Page>, meetup: Meetup) {
  const page = await visit(`/m/${meetup.linkToken}`)
  await page.getByRole('button', { name: "I'm Sara Khan" }).click()
  await search(page).waitFor()
  return page
}

const search = (page: Page) => page.getByRole('combobox', { name: 'Where are you coming from?' })
const suggestions = (page: Page) => page.getByRole('option')
const saveButton = (page: Page) => page.getByRole('button', { name: 'Save' })
/** Your own row once saved: "Coming from Somerville, MA. Change" */
const saved = (page: Page) => page.locator('.meetup__coming-from')
const waitForSaved = (page: Page) => saved(page).waitFor()

async function searchAndChoose(page: Page, query: string, choice: string) {
  await search(page).fill(query)
  await suggestions(page).filter({ hasText: choice }).first().click()
}

test.group('Starting point | search', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('choosing a searched place "{query}" saves it as "{words}"')
    .with([
      { query: 'Providence', words: 'Providence, RI' },
      { query: 'Kendall', words: 'Cambridge, MA' },
      { query: 'Somerville MA', words: 'Somerville, MA' },
    ])
    .run(async ({ visit, assert }, { query, words }) => {
      const meetup = await demoMeetup()
      const page = await openAsSara(visit, meetup)

      await searchAndChoose(page, query, query.split(' ')[0])
      await saveButton(page).click()

      await waitForSaved(page)
      assert.include(await saved(page).innerText(), words)
      const sara = await Attendee.findOrFail(attendee(meetup, 'Sara Khan').id)
      assert.equal(sara.travelMode, 'driving')
      assert.equal(sara.state, 'responded')
    })

  test('there is no choice of travel mode for now', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)
    assert.equal(await page.locator('input[name=travel_mode]').count(), 0)
  })

  test('a search with no matches says so instead of showing nothing', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)
    await search(page).fill('Atlantis')

    const message = page.getByRole('alert')
    await message.waitFor()
    assert.include(await message.innerText(), 'No places match "Atlantis"')
    assert.equal(await suggestions(page).count(), 0)
    assert.isTrue(await saveButton(page).isDisabled())
  })

  test('Save stays off until a place is chosen', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)
    assert.isTrue(await saveButton(page).isDisabled())

    await searchAndChoose(page, 'Somerville', 'Somerville')
    assert.isFalse(await saveButton(page).isDisabled())
  })

  test('editing the search after choosing a place drops that choice', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)
    await searchAndChoose(page, 'Somerville', 'Somerville')
    assert.isFalse(await saveButton(page).isDisabled())

    await search(page).fill('Provid')
    assert.isTrue(await saveButton(page).isDisabled())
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

test.group('Starting point | keyboard', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('arrows pick a suggestion, Enter chooses it, Enter again saves', async ({
    visit,
    assert,
  }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)
    await search(page).pressSequentially('Somerville')
    await suggestions(page).first().waitFor()

    await search(page).press('ArrowDown')
    assert.equal(await suggestions(page).first().getAttribute('aria-selected'), 'true')
    await search(page).press('Enter')

    // The chosen place shows in the field, and only there.
    assert.include(await search(page).inputValue(), 'Somerville')
    assert.equal(await suggestions(page).count(), 0)
    await search(page).press('Enter')

    await waitForSaved(page)
    assert.include(await saved(page).innerText(), 'Somerville, MA')
  })

  test('Tab steps through the suggestions', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)
    await search(page).pressSequentially('Providence')
    await suggestions(page).first().waitFor()

    await search(page).press('Tab')
    assert.equal(await suggestions(page).first().getAttribute('aria-selected'), 'true')
    assert.isTrue(await search(page).evaluate((el) => el === el.ownerDocument.activeElement))
    await search(page).press('Enter')
    assert.include(await search(page).inputValue(), 'Providence')
    assert.isFalse(await saveButton(page).isDisabled())
  })
})

test.group('Starting point | current location', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('the current location saves the nearest town', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)
    await page.context().grantPermissions(['geolocation'])
    // Davis Square, Somerville
    await page.context().setGeolocation({ latitude: 42.3967, longitude: -71.1226 })
    await page.getByRole('button', { name: 'Use my current location' }).click()
    // The town shows in the field before saving.
    await page.waitForFunction(
      () =>
        (globalThis as any).document.querySelector('#starting-point')?.value === 'Somerville, MA'
    )
    await saveButton(page).click()

    await waitForSaved(page)
    assert.include(await saved(page).innerText(), 'Somerville, MA')
  })

  test('a refused location request explains what to do instead', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await openAsSara(visit, meetup)
    await page.context().clearPermissions()

    await page.getByRole('button', { name: 'Use my current location' }).click()

    const message = page.getByRole('alert')
    await message.waitFor()
    assert.include(await message.innerText(), "Couldn't get your location. Type a town instead.")
    assert.isTrue(await saveButton(page).isDisabled())
  })
})

test.group('Starting point | changing it', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  /** Sara saves Somerville, then taps Change. */
  async function savedThenChange(visit: (url: string) => Promise<Page>, meetup: Meetup) {
    const page = await openAsSara(visit, meetup)
    await searchAndChoose(page, 'Somerville', 'Somerville')
    await saveButton(page).click()
    await waitForSaved(page)
    await page.getByRole('link', { name: 'Change' }).click()
    await search(page).waitFor()
    return page
  }

  test('Change starts from the saved place', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await savedThenChange(visit, meetup)

    assert.equal(await search(page).inputValue(), 'Somerville, MA')
    assert.isFalse(await saveButton(page).isDisabled(), 'can save without searching again')
  })

  test('saving again unchanged keeps everything as it was', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await savedThenChange(visit, meetup)

    await saveButton(page).click()
    await waitForSaved(page)

    assert.include(await saved(page).innerText(), 'Somerville, MA')
  })

  test('choosing another place replaces the saved one', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await savedThenChange(visit, meetup)

    await searchAndChoose(page, 'Kendall', 'Kendall')
    await saveButton(page).click()
    await waitForSaved(page)

    assert.include(await saved(page).innerText(), 'Cambridge, MA')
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

    assert.equal(await search(page).inputValue(), 'Somerville, MA')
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
    await searchAndChoose(phone, 'Somerville', 'Somerville')
    await saveButton(phone).click()
    await waitForSaved(phone)

    const laptopContext = await browser.newContext()
    const laptop = await laptopContext.newPage()
    await laptop.goto(`${baseUrl}/m/${meetup.linkToken}`)
    const saraRow = laptop.locator('.meetup__person', { hasText: 'Sara Khan' })
    assert.equal(await laptop.getByRole('button', { name: "I'm Sara Khan" }).count(), 0)
    assert.include(await saraRow.innerText(), 'Coming')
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
    await search(page).waitFor()

    assert.isFalse(await mark.reloaded())
    // The row slides open on the next animation frame: wait for it.
    await page.locator('.meetup__drawer.is-open').waitFor()
    const row = page.locator('.meetup__person--me')
    assert.include(await row.innerText(), 'Sara Khan')
    assert.include(await row.innerText(), 'you')
    // The other names are no longer offered once you are someone.
    assert.equal(await page.getByRole('button', { name: "I'm Dev Patel" }).count(), 0)
  })

  test('tapping two names at once claims only the first', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await visit(`/m/${meetup.linkToken}`)
    await page.getByRole('button', { name: "I'm Dev Patel" }).waitFor()

    // Both taps land before the first answer comes back.
    await page.evaluate(() => {
      const doc = (globalThis as any).document
      doc.querySelector('[aria-label="I\'m Sara Khan"]').click()
      doc.querySelector('[aria-label="I\'m Dev Patel"]').click()
    })
    await search(page).waitFor()

    const claimed = await Attendee.query()
      .where('meetup_id', meetup.id)
      .where('role', 'guest')
      .whereNotNull('claim_token')
      .select('full_name')
    assert.deepEqual(
      claimed.map((a) => a.fullName),
      ['Sara Khan']
    )
    assert.include(await page.locator('.meetup__person--me').innerText(), 'Sara Khan')
  })

  test('Save, Change and Not me all stay on the same page', async ({ visit, assert }) => {
    const meetup = await demoMeetup()
    const page = await visit(`/m/${meetup.linkToken}`)
    const mark = await markPage(page)

    await page.getByRole('button', { name: "I'm Sara Khan" }).click()
    await searchAndChoose(page, 'Somerville', 'Somerville')
    await saveButton(page).click()
    await waitForSaved(page)
    assert.include(await saved(page).innerText(), 'Somerville, MA')

    await page.getByRole('link', { name: 'Change' }).click()
    await search(page).waitFor()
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
    await search(other).waitFor()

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
    await search(page).waitFor()
    assert.include(await page.locator('.meetup__person--me').innerText(), 'Sara Khan')

    await page.getByRole('button', { name: 'Not Sara?' }).click()
    await page.getByRole('button', { name: "I'm Sara Khan" }).waitFor()
    const sara = await Attendee.findOrFail(attendee(meetup, 'Sara Khan').id)
    assert.isNull(sara.claimToken)
  })
})
