import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import type { Page } from 'playwright'
import env from '#start/env'
import { createMeetup } from '#services/meetup_service'

/**
 * Slice 4 in a real browser: answering the place on offer swaps the page
 * in place, and another device's answer shows up without a reload.
 */

const baseUrl = `http://${env.get('HOST')}:${env.get('PORT')}`

async function respondAs(page: Page, url: string, name: string, query: string) {
  await page.goto(url)
  await page.getByRole('button', { name: `I'm ${name}` }).click()
  await page.getByRole('combobox', { name: 'Where are you coming from?' }).fill(query)
  await page.getByRole('option').filter({ hasText: query }).first().click()
  await page.getByRole('button', { name: 'Save' }).click()
  await page.locator('.meetup__coming-from').waitFor()
}

test.group('Agreeing in the browser', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('asking for closer and accepting confirm the meetup on both devices', async ({
    browser,
    assert,
  }) => {
    const meetup = await createMeetup({
      intent: 'coffee',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }, { fullName: 'Dev Patel' }],
      organiserStartingPoint: {
        place: { lat: 41.9837, lng: -71.3495, label: 'North Attleboro, MA' },
      },
      time: { timezone: 'America/New_York', start: '2026-12-01T16:00:00-05:00' },
    })
    const url = `${baseUrl}/m/${meetup.linkToken}`
    const saraContext = await browser.newContext()
    const devContext = await browser.newContext()
    const sara = await saraContext.newPage()
    const dev = await devContext.newPage()

    await respondAs(sara, url, 'Sara Khan', 'Kendall')
    await respondAs(dev, url, 'Dev Patel', 'Providence')
    await dev.locator('.meetup__proposal').waitFor()
    const firstPick = await dev.locator('.meetup__venue').innerText()
    assert.equal(await dev.locator('[data-phase-label]').textContent(), 'Agreeing on a place')

    await dev.getByRole('button', { name: "Thumbs down: doesn't work for me" }).click()
    await dev.getByRole('button', { name: 'Closer to me' }).click()
    await dev.locator('.meetup__notice').waitFor()
    const newPick = await dev.locator('.meetup__venue').innerText()
    assert.notEqual(newPick, firstPick)

    // Sara's open page notices the new place by itself.
    await sara.locator('.meetup__venue', { hasText: newPick }).waitFor({ timeout: 10000 })
    await sara.getByRole('button', { name: 'Thumbs up: works for me' }).click()
    await sara.locator('.meetup__proposal--confirmed').waitFor()
    assert.equal(await sara.locator('[data-phase-label]').textContent(), 'Confirmed')

    await dev.locator('.meetup__proposal--confirmed').waitFor({ timeout: 10000 })
  })
})
