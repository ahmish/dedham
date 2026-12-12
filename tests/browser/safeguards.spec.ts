import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { createMeetup } from '#services/meetup_service'

/** Issue #2: text in a meetup never runs as script on its page. */
test.group('Safeguards | meetup text never runs as script', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('a venue preference built to break out of the page script does not run', async ({
    visit,
    assert,
  }) => {
    const meetup = await createMeetup({
      intent: 'coffee',
      organiserName: 'Ahmed',
      invitees: [{ fullName: 'Sara' }],
      venuePreference: "',(globalThis.__injected='ran'),'",
      time: { timezone: 'America/New_York', start: '2037-12-01T16:00:00-05:00' },
    })

    const page = await visit(`/m/${meetup.linkToken}`)
    // The page's own script ran (the names can be tapped), the injected text didn't.
    await page.getByRole('button', { name: "I'm Sara" }).waitFor()
    await page.waitForTimeout(300)

    assert.isUndefined(await page.evaluate<unknown>('globalThis.__injected'))
    assert.include(
      await page.locator('[data-preference-label]').innerText(),
      "',(globalThis.__injected='ran'),'"
    )
  })
})
