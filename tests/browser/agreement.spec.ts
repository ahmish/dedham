import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import type { Page } from 'playwright'
import env from '#start/env'
import Meetup from '#models/meetup'
import { createMeetup, organiserLink } from '#services/meetup_service'

/**
 * Slice 4 in a real browser: voting on the place on offer swaps the page
 * in place, and another device's vote or comment shows up without a reload.
 */

const baseUrl = `http://${env.get('HOST')}:${env.get('PORT')}`

/**
 * Say where this person is coming from. A guest taps their name; the
 * organiser's name can't be tapped, so they come in through their
 * organiser link.
 */
async function respondAs(page: Page, url: string, name: string, query: string) {
  if (name === 'Ahmed Abdalla') {
    const meetup = await Meetup.query()
      .where('link_token', url.split('/m/')[1])
      .preload('attendees')
      .firstOrFail()
    await page.goto(`${baseUrl}${new URL(organiserLink(meetup)!).pathname}`)
  } else {
    await page.goto(url)
    await page.getByRole('button', { name: `I'm ${name}` }).click()
  }
  await page.getByRole('combobox', { name: 'Where are you coming from?' }).fill(query)
  await page.getByRole('option').filter({ hasText: query }).first().click()
  await page.getByRole('button', { name: 'Save' }).click()
  await page.locator('.meetup__coming-from').waitFor()
}

test.group('Agreeing in the browser', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('a thumbs down with a comment reaches the organiser, who offers another place; then it confirms everywhere', async ({
    browser,
    assert,
  }) => {
    const meetup = await createMeetup({
      intent: 'coffee',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }, { fullName: 'Dev Patel' }],
      time: { timezone: 'America/New_York', start: '2037-12-01T16:00:00-05:00' },
    })
    const url = `${baseUrl}/m/${meetup.linkToken}`
    const device = async () => {
      const context = await browser.newContext()
      return context.newPage()
    }
    const [ahmed, sara, dev] = [await device(), await device(), await device()]

    await respondAs(ahmed, url, 'Ahmed Abdalla', 'North Attleboro')
    await respondAs(sara, url, 'Sara Khan', 'Kendall')
    await respondAs(dev, url, 'Dev Patel', 'Providence')
    await dev.locator('.meetup__proposal').waitFor()
    const firstPick = await dev.locator('.meetup__venue').innerText()
    assert.equal(await dev.locator('[data-phase-label]').textContent(), 'Agreeing on a place')

    // Dev says no, and why. Nothing changes on its own.
    await dev.getByRole('button', { name: "Thumbs down: doesn't work for me" }).click()
    const send = dev.getByRole('button', { name: 'Send' })
    assert.isTrue(await send.isDisabled(), 'nothing to send yet')
    await dev.getByLabel('Feedback for Ahmed').fill('Somewhere quieter?')
    await send.click()
    // Sent: the button is off again until the text changes.
    await dev.locator('.meetup__comment button:disabled').waitFor()
    assert.equal(await dev.getByLabel('Feedback for Ahmed').inputValue(), 'Somewhere quieter?')
    // The same after a reload.
    await dev.reload()
    await dev.getByLabel('Feedback for Ahmed').waitFor()
    assert.isTrue(await send.isDisabled(), 'unchanged after a reload')
    await dev.getByLabel('Feedback for Ahmed').fill('Somewhere quieter, please')
    assert.isFalse(await send.isDisabled())
    await send.click()
    await dev.locator('.meetup__comment button:disabled').waitFor()
    assert.equal(await dev.locator('.meetup__venue').innerText(), firstPick)

    // The organiser's open page shows it by itself, and Ahmed offers another place.
    await ahmed.getByText('Somewhere quieter, please').waitFor({ timeout: 10000 })
    await ahmed.getByText('Offer another place instead').click()
    await ahmed
      .getByRole('button', { name: /^Offer / })
      .first()
      .click()
    await ahmed.locator('.meetup__notice').waitFor()
    const newPick = await ahmed.locator('.meetup__venue').innerText()
    assert.notEqual(newPick, firstPick)

    // Everyone votes again on it. (A second tap on your thumb takes it back.)
    const saraUp = sara.getByRole('button', { name: 'Thumbs up: works for me' })
    await sara.locator('.meetup__venue', { hasText: newPick }).waitFor({ timeout: 10000 })
    await saraUp.click()
    await sara.locator('.meetup__vote[aria-pressed="true"]').waitFor()
    await saraUp.click()
    await sara.locator('.meetup__vote[aria-pressed="true"]').waitFor({ state: 'detached' })
    for (const page of [sara, dev]) {
      await page.locator('.meetup__venue', { hasText: newPick }).waitFor({ timeout: 10000 })
      await page.getByRole('button', { name: 'Thumbs up: works for me' }).click()
    }
    await dev.locator('.meetup__proposal--confirmed').waitFor()
    assert.equal(await dev.locator('[data-phase-label]').textContent(), 'Confirmed')
    await ahmed.locator('.meetup__proposal--confirmed').waitFor({ timeout: 10000 })
  })

  test("a guest's suggested place reaches the organiser, who offers it in one tap", async ({
    browser,
    assert,
  }) => {
    const meetup = await createMeetup({
      intent: 'dinner',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }],
      time: { timezone: 'America/New_York', start: '2037-12-01T19:00:00-05:00' },
    })
    const url = `${baseUrl}/m/${meetup.linkToken}`
    const device = async () => {
      const context = await browser.newContext()
      return context.newPage()
    }
    const [ahmed, sara] = [await device(), await device()]
    await respondAs(ahmed, url, 'Ahmed Abdalla', 'North Attleboro')
    await respondAs(sara, url, 'Sara Khan', 'Kendall')
    await sara.locator('.meetup__proposal').waitFor()

    // Sara says no and picks a place by keyboard.
    await sara.getByRole('button', { name: "Thumbs down: doesn't work for me" }).click()
    const place = sara.getByRole('combobox', { name: 'Suggest a place instead (optional)' })
    await place.pressSequentially('Lantern')
    await sara.getByRole('option').first().waitFor()
    await place.press('ArrowDown')
    await place.press('Enter')
    await sara.getByRole('button', { name: 'Send' }).click()
    await sara.getByText('You suggested Lantern House').waitFor()

    // Ahmed sees it and offers it.
    const offer = ahmed.getByRole('button', { name: "Offer Lantern House, Sara's suggestion" })
    await offer.waitFor({ timeout: 10000 })
    await offer.click()
    await ahmed.locator('.meetup__venue', { hasText: 'Lantern House' }).waitFor()

    await sara.locator('.meetup__venue', { hasText: 'Lantern House' }).waitFor({ timeout: 10000 })
    await sara.getByRole('button', { name: 'Thumbs up: works for me' }).click()
    await sara.locator('.meetup__proposal--confirmed').waitFor()
    assert.equal(await sara.locator('[data-phase-label]').textContent(), 'Confirmed')
  })
})
