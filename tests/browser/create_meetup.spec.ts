import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import type { Browser, Page } from 'playwright'
import { DateTime } from 'luxon'
import env from '#start/env'
import Meetup from '#models/meetup'

/**
 * A host plans a meetup on the web, on a phone and on a computer: from the
 * home page's "Get started" to the meetup page with the link to share.
 */

const baseUrl = `http://${env.get('HOST')}:${env.get('PORT')}`

const SCREENS = {
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1280, height: 800 } },
}

async function open(browser: Browser, screen: keyof typeof SCREENS, javaScriptEnabled = true) {
  const context = await browser.newContext({
    ...SCREENS[screen],
    javaScriptEnabled,
    timezoneId: 'America/Chicago',
  })
  // Record what the page copies, instead of reading the system clipboard.
  await context.addInitScript(
    `Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => { globalThis.__copied = text } },
    })`
  )
  return { context, page: await context.newPage() }
}

const nextWeekAt = (hour: number) =>
  DateTime.now()
    .setZone('America/Chicago')
    .plus({ weeks: 1 })
    .set({ hour, minute: 0 })
    .toFormat("yyyy-MM-dd'T'HH:mm")

/** The page script has started (it shows "+ Add someone"). */
async function formReady(page: Page) {
  await page.getByRole('button', { name: '+ Add someone' }).waitFor()
}

/** No sideways scrolling: everything fits the screen. */
async function fitsWidth(page: Page) {
  return page.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth')
}

test.group('Plan a meetup on the web', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  for (const screen of ['phone', 'desktop'] as const) {
    test(`on a ${screen}: Get started, fill in, and land on the meetup ready to share`, async ({
      browser,
      assert,
      cleanup,
    }) => {
      const { context, page } = await open(browser, screen)
      cleanup(() => context.close())

      await page.goto(`${baseUrl}/`)
      await page.getByRole('link', { name: 'Get started' }).click()
      await formReady(page)
      assert.isTrue(await fitsWidth(page), 'the form fits the screen')

      await page.getByText('Dinner', { exact: true }).click()
      await page.getByLabel('Your name').fill('Ahmed Abdalla')
      await page.getByLabel('Invitee 1').fill('Sara Khan')
      await page.getByLabel('Invitee 2').fill('Dev Patel')
      await page.getByRole('button', { name: '+ Add someone' }).click()
      await page.getByLabel('Invitee 3').fill('Efe Ade')
      await page.getByLabel('Day and time').fill(nextWeekAt(19))
      await page.getByRole('button', { name: 'Create meetup' }).click()

      await page.waitForURL(/\/m\/[\w-]+\?created=1$/)
      await page.getByText('Your meetup is ready. Share this link').waitFor()
      const meetup = await Meetup.query().preload('attendees').firstOrFail()
      assert.equal(meetup.title, 'Dinner with Ahmed, Sara, Dev and Efe')
      // The browser's own time zone, so 7pm means 7pm where the host is.
      assert.equal(meetup.timezone, 'America/Chicago')
      assert.equal(meetup.startAt!.setZone('America/Chicago').hour, 19)

      const link = `${env.get('APP_URL')}/m/${meetup.linkToken}`
      assert.equal(await page.getByLabel('Meetup link').inputValue(), link)
      // The host is the organiser here: their row is open for where they're coming from.
      await page.getByLabel('Where are you coming from?').waitFor()
      assert.include(await page.locator('.meetup__person--me').innerText(), 'Ahmed Abdalla')
      assert.isTrue(await fitsWidth(page), 'the meetup page fits the screen')

      await page.getByRole('button', { name: 'Copy' }).click()
      await page.getByRole('button', { name: 'Copied' }).waitFor()
      assert.equal(await page.evaluate<string>('globalThis.__copied'), link)
    })
  }

  test('a rough window shows its own fields, and a problem keeps what was typed', async ({
    browser,
    assert,
    cleanup,
  }) => {
    const { context, page } = await open(browser, 'phone')
    cleanup(() => context.close())
    await page.goto(`${baseUrl}/create`)
    await formReady(page)

    assert.isFalse(await page.getByLabel('From', { exact: true }).isVisible())
    await page.getByText('A rough window', { exact: true }).click()
    await page.getByLabel('From', { exact: true }).waitFor()
    assert.isFalse(await page.getByLabel('Day and time').isVisible())

    await page.getByLabel('Your name').fill('Ahmed')
    await page.getByLabel('Invitee 1').fill('Sara')
    await page.getByLabel('From', { exact: true }).fill(nextWeekAt(17))
    await page.getByLabel('To', { exact: true }).fill(nextWeekAt(14))
    await page.getByRole('button', { name: 'Create meetup' }).click()

    await page.getByText('The window has to end after it starts.').waitFor()
    assert.equal(await page.getByLabel('Your name').inputValue(), 'Ahmed')
    assert.equal(await page.getByLabel('Invitee 1').inputValue(), 'Sara')
    assert.isTrue(
      await page.getByLabel('From', { exact: true }).isVisible(),
      'still on the window fields'
    )
    assert.equal(
      await Meetup.query()
        .count('* as total')
        .first()
        .then((r) => Number(r?.$extras.total)),
      0
    )
  })

  test('works without JavaScript', async ({ browser, assert, cleanup }) => {
    const { context, page } = await open(browser, 'phone', false)
    cleanup(() => context.close())
    await page.goto(`${baseUrl}/create`)

    await page.getByLabel('Your name').fill('Ahmed')
    await page.getByLabel('Invitee 1').fill('Sara')
    await page.getByLabel('Day and time').fill(nextWeekAt(9))
    await page.getByRole('button', { name: 'Create meetup' }).click()

    await page.getByText('Your meetup is ready. Share this link').waitFor()
    const meetup = await Meetup.firstOrFail()
    assert.equal(meetup.title, 'Coffee with Ahmed and Sara')
    // Without the page script the browser can't say its time zone.
    assert.equal(meetup.timezone, 'America/New_York')
  })
})
