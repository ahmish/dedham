import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import env from '#start/env'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { organiserLink, createMeetup } from '#services/meetup_service'

/**
 * Slice 5 in a real browser: the organiser's assistant moves the meetup,
 * then cancels it, and a guest's open page shows each change by itself.
 */

const baseUrl = `http://${env.get('HOST')}:${env.get('PORT')}`

async function callTool(name: string, args: Record<string, unknown>) {
  const assistant = new Client({ name: 'test-assistant', version: '0.0.0' })
  await assistant.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`)))
  await assistant.callTool({ name, arguments: args })
  await assistant.close()
}

test.group('The plan holds in the browser', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test("a move and then a cancel show on a guest's open page without a reload", async ({
    browser,
    assert,
  }) => {
    const meetup = await createMeetup({
      intent: 'coffee',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }],
      organiserStartingPoint: {
        place: { lat: 41.9837, lng: -71.3495, label: 'North Attleboro, MA' },
      },
      time: { timezone: 'America/New_York', start: '2027-12-07T16:00:00-05:00' },
    })
    const context = await browser.newContext()
    const sara = await context.newPage()
    await sara.goto(`${baseUrl}/m/${meetup.linkToken}`)
    await sara.getByRole('button', { name: "I'm Sara Khan" }).click()
    await sara.getByRole('combobox', { name: 'Where are you coming from?' }).fill('Kendall')
    await sara.getByRole('option').filter({ hasText: 'Kendall' }).first().click()
    await sara.getByRole('button', { name: 'Save' }).click()
    await sara.locator('.meetup__proposal').waitFor()
    await sara.getByRole('button', { name: 'Thumbs up: works for me' }).click()
    await sara.locator('.meetup__proposal--confirmed').waitFor()

    await callTool('update_meetup', {
      meetup_id: meetup.id,
      time: { timezone: 'America/New_York', start: '2027-12-07T17:00:00-05:00' },
    })
    await sara
      .locator('[data-time-label]', { hasText: 'Tue 7 Dec, 5pm Eastern' })
      .waitFor({ timeout: 10_000 })
    assert.equal(await sara.locator('[data-phase-label]').textContent(), 'Agreeing on a place')
    assert.equal(
      await sara
        .getByRole('button', { name: 'Thumbs up: works for me' })
        .getAttribute('aria-pressed'),
      'false',
      'everyone votes again'
    )

    await callTool('delete_meetup', { meetup_id: meetup.id })
    await sara.getByText('This meetup was cancelled.').waitFor({ timeout: 10_000 })
    assert.equal(await sara.locator('[data-phase-label]').textContent(), 'Cancelled')
  })

  test('the organiser moves the meetup, then cancels it, from the page', async ({
    browser,
    assert,
  }) => {
    const meetup = await createMeetup({
      intent: 'coffee',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }],
      time: { timezone: 'America/New_York', start: '2027-12-07T16:00:00-05:00' },
    })
    const context = await browser.newContext()
    const ahmed = await context.newPage()
    // The organiser's name can't be tapped: they come in through their organiser link.
    await ahmed.goto(`${baseUrl}${new URL(organiserLink(meetup)!).pathname}`)
    await ahmed.getByRole('combobox', { name: 'Where are you coming from?' }).fill('North')
    await ahmed.getByRole('option').filter({ hasText: 'North Attleboro' }).first().click()
    await ahmed.getByRole('button', { name: 'Save' }).click()
    await ahmed.locator('.meetup__coming-from').waitFor()

    await ahmed.getByText('Change the plan').click()
    await ahmed.getByLabel('Start').fill('2027-12-07T17:00')
    await ahmed.getByRole('button', { name: 'Save the new time' }).click()
    await ahmed
      .locator('[data-time-label]', { hasText: 'Tue 7 Dec, 5pm Eastern' })
      .waitFor({ timeout: 10_000 })
    // The panel stays open after the page section is swapped in.
    assert.isTrue(await ahmed.getByRole('button', { name: 'Cancel the meetup' }).isVisible())

    ahmed.once('dialog', (dialog) => dialog.accept())
    await ahmed.getByRole('button', { name: 'Cancel the meetup' }).click()
    await ahmed.getByText('This meetup was cancelled.').waitFor()
    assert.equal(await ahmed.locator('[data-phase-label]').textContent(), 'Cancelled')
  })

  test('an open page shows "Looking for" only while there is a preference', async ({
    browser,
    assert,
  }) => {
    const meetup = await createMeetup({
      intent: 'dinner',
      organiserName: 'Ahmed Abdalla',
      invitees: [{ fullName: 'Sara Khan' }],
      time: { timezone: 'America/New_York', start: '2027-12-07T19:00:00-05:00' },
    })
    const context = await browser.newContext()
    const page = await context.newPage()
    await page.goto(`${baseUrl}/m/${meetup.linkToken}`)
    const label = page.locator('[data-preference-label]')
    assert.isFalse(await label.isVisible(), 'no preference: nothing shown')

    await callTool('update_meetup', { meetup_id: meetup.id, venue_preference: 'Italian' })
    await page.getByText('Looking for: Italian').waitFor({ timeout: 10_000 })

    await callTool('update_meetup', { meetup_id: meetup.id, venue_preference: null })
    await label.waitFor({ state: 'hidden', timeout: 10_000 })
    assert.equal(await label.textContent(), '')
  })
})
