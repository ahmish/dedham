import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import Meetup from '#models/meetup'

/**
 * The tool explorer: a hidden page for calling each MCP tool by hand.
 */

const explorerUrl = '/agent/test-mcp-secret'

const textOf = (response: { text(): string }) =>
  response
    .text()
    .replaceAll('&#39;', "'")
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')

const createArgs = {
  intent: 'lunch',
  organiser_name: 'Ahmed Abdalla',
  invitees: [{ full_name: 'Sara Khan' }, { full_name: 'Dev Patel' }],
  time: {
    timezone: 'America/New_York',
    window: { earliest: '2026-12-01T12:00:00-05:00', latest: '2026-12-01T14:00:00-05:00' },
  },
}

test.group('Tool explorer', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('is hidden behind the MCP secret', async ({ client }) => {
    const response = await client.get('/agent/wrong-secret')
    response.assertStatus(404)
  })

  test('lists every tool the MCP server offers, with an example for the selected one', async ({
    client,
    assert,
  }) => {
    const response = await client.get(explorerUrl)
    response.assertStatus(200)
    const page = textOf(response)
    for (const name of ['create_meetup', 'get_meetup', 'update_meetup', 'delete_meetup']) {
      assert.include(page, `?tool=${name}`)
    }
    // create_meetup is first: its example is ready to run, and its schema is shown.
    assert.include(page, 'Run create_meetup')
    assert.include(page, '"organiser_name": "Ahmed Abdalla"')
    assert.include(page, 'Input schema')
  })

  test('creates a meetup, shows the answer and remembers the meetup for the next tool', async ({
    client,
    assert,
  }) => {
    const response = await client
      .post(explorerUrl)
      .form({ tool: 'create_meetup', arguments: JSON.stringify(createArgs) })
      .withCsrfToken()

    response.assertStatus(200)
    const page = textOf(response)
    assert.include(page, 'create_meetup answered')
    assert.include(page, 'Lunch with Ahmed, Sara and Dev is set up')
    assert.include(page, 'Open the meetup page')
    const meetup = await Meetup.query()
      .where('title', 'Lunch with Ahmed, Sara and Dev')
      .firstOrFail()
    assert.include(page, `"meetup_id": "${meetup.id}"`)
    const remembered = response.cookie('agent_meetup_id')?.value
    assert.equal(remembered, meetup.id)

    // The next tool's example carries that meetup.
    const next = await client
      .get(`${explorerUrl}?tool=get_meetup`)
      .cookie('agent_meetup_id', meetup.id)
    assert.include(textOf(next), `"meetup_id": "${meetup.id}"`)
    assert.include(textOf(next), 'Run get_meetup')
  })

  test('calls any tool and shows its answer', async ({ client, assert }) => {
    const created = await client
      .post(explorerUrl)
      .form({ tool: 'create_meetup', arguments: JSON.stringify(createArgs) })
      .withCsrfToken()
    const id = created.cookie('agent_meetup_id')!.value

    const response = await client
      .post(explorerUrl)
      .form({ tool: 'get_meetup', arguments: JSON.stringify({ meetup_id: id }) })
      .withCsrfToken()
    const page = textOf(response)
    assert.include(page, 'get_meetup answered')
    assert.include(page, "Waiting for Ahmed, Sara and Dev to add where they're coming from.")
  })

  test("shows the tool's own error when the arguments are wrong", async ({ client, assert }) => {
    const response = await client
      .post(explorerUrl)
      .form({ tool: 'get_meetup', arguments: JSON.stringify({ meetup_id: 'nope' }) })
      .withCsrfToken()
    const page = textOf(response)
    assert.include(page, 'The tool refused: <code>not_found</code>')
    assert.include(page, 'No meetup with that id.')
  })

  test("says so when the arguments aren't JSON, without calling the tool", async ({
    client,
    assert,
  }) => {
    const before = await Meetup.query().count('* as total')
    const response = await client
      .post(explorerUrl)
      .form({ tool: 'create_meetup', arguments: '{ not json' })
      .withCsrfToken()
    const page = textOf(response)
    assert.include(page, 'The tool refused: <code>invalid_json</code>')
    assert.include(page, '{ not json', 'keeps what was typed')
    const after = await Meetup.query().count('* as total')
    assert.equal(after[0].$extras.total, before[0].$extras.total)
  })
})
