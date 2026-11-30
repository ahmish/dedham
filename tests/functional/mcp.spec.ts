import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import env from '#start/env'
import Meetup from '#models/meetup'

const baseUrl = `http://${env.get('HOST')}:${env.get('PORT')}`
const mcpUrl = `${baseUrl}/mcp/test-mcp-secret`

async function connect() {
  const client = new Client({ name: 'test-assistant', version: '0.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl)))
  return client
}

function body(result: Awaited<ReturnType<Client['callTool']>>) {
  const [first] = result.content as { type: string; text: string }[]
  return JSON.parse(first.text)
}

const tuesdayAfternoon = {
  timezone: 'America/New_York',
  window: { earliest: '2026-12-01T14:00:00-05:00', latest: '2026-12-01T17:00:00-05:00' },
}

test.group('MCP endpoint', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('is hidden behind the secret in its URL', async ({ assert }) => {
    const response = await fetch(`${baseUrl}/mcp/wrong-secret`, { method: 'POST' })
    assert.equal(response.status, 404)
  })

  test('accepts only POST, since it keeps no sessions', async ({ assert }) => {
    const response = await fetch(mcpUrl)
    assert.equal(response.status, 405)
  })

  test('offers create, get, update and delete for meetups', async ({ assert }) => {
    const client = await connect()
    const { tools } = await client.listTools()
    assert.sameMembers(
      tools.map((tool) => tool.name),
      ['create_meetup', 'get_meetup', 'update_meetup', 'delete_meetup']
    )
    await client.close()
  })

  test('tells assistants it plans any kind of meetup, not only coffee', async ({ assert }) => {
    const client = await connect()
    const instructions = client.getInstructions() ?? ''
    const { tools } = await client.listTools()
    await client.close()

    const create = tools.find((tool) => tool.name === 'create_meetup')!
    for (const text of [instructions, create.description ?? '']) {
      for (const kind of ['coffee', 'lunch', 'dinner', 'drinks']) assert.include(text, kind)
      assert.include(text, 'any')
    }
    const intent = (create.inputSchema.properties as Record<string, { enum?: string[] }>).intent
    assert.sameMembers(intent.enum!, ['coffee', 'breakfast', 'lunch', 'dinner', 'drinks', 'other'])
  })
})

test.group('create_meetup', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('creates a three-person meetup and returns its shared link', async ({ assert }) => {
    const client = await connect()
    const result = await client.callTool({
      name: 'create_meetup',
      arguments: {
        intent: 'coffee',
        organiser_name: 'Ahmed Abdalla',
        invitees: [{ full_name: 'Sara Khan' }, { full_name: 'Dev Patel' }],
        time: tuesdayAfternoon,
      },
    })
    await client.close()

    assert.isUndefined(result.isError)
    const meetup = body(result)
    assert.equal(meetup.version, 1)
    assert.equal(meetup.meetup.title, 'Coffee with Ahmed, Sara and Dev')
    assert.equal(meetup.meetup.phase, 'gathering')
    assert.equal(meetup.meetup.time_label, 'Tue 1 Dec, between 2pm and 5pm Eastern')
    assert.match(meetup.meetup.link_url, /^http:\/\/localhost:\d+\/m\/[A-Za-z0-9_-]{32}$/)
    assert.include(meetup.summary, `Share this link with Sara and Dev: ${meetup.meetup.link_url}`)
    assert.deepEqual(
      meetup.attendees.map((a: { full_name: string; role: string }) => [a.full_name, a.role]),
      [
        ['Ahmed Abdalla', 'organiser'],
        ['Sara Khan', 'guest'],
        ['Dev Patel', 'guest'],
      ]
    )

    const stored = await Meetup.query()
      .where('id', meetup.meetup.meetup_id)
      .preload('attendees')
      .firstOrFail()
    assert.lengthOf(stored.attendees, 3)
  })

  test('titles a {kind} meetup "{title}"')
    .with([
      { kind: 'lunch', intent: 'lunch', title: 'Lunch with Ahmed and Sara' },
      { kind: 'drinks', intent: 'drinks', title: 'Drinks with Ahmed and Sara' },
      { kind: 'catch-all', intent: 'other', title: 'Meetup with Ahmed and Sara' },
      { kind: 'kind-not-given', intent: undefined, title: 'Meetup with Ahmed and Sara' },
    ])
    .run(async ({ assert }, { intent, title }) => {
      const client = await connect()
      const result = await client.callTool({
        name: 'create_meetup',
        arguments: {
          ...(intent ? { intent } : {}),
          organiser_name: 'Ahmed',
          invitees: [{ full_name: 'Sara' }],
          time: tuesdayAfternoon,
        },
      })
      await client.close()

      assert.isUndefined(result.isError)
      assert.equal(body(result).meetup.title, title)
      const stored = await Meetup.findOrFail(body(result).meetup.meetup_id)
      assert.equal(stored.intent, intent ?? 'other')
    })

  test('keeps the title the assistant gives for any kind of meetup', async ({ assert }) => {
    const client = await connect()
    const result = await client.callTool({
      name: 'create_meetup',
      arguments: {
        intent: 'other',
        title: 'Walk around Fresh Pond',
        organiser_name: 'Ahmed',
        invitees: [{ full_name: 'Sara' }],
        time: tuesdayAfternoon,
      },
    })
    await client.close()

    assert.equal(body(result).meetup.title, 'Walk around Fresh Pond')
  })

  test('rejects a kind of meetup it does not know', async ({ assert }) => {
    const client = await connect()
    const result = await client.callTool({
      name: 'create_meetup',
      arguments: {
        intent: 'skydiving',
        organiser_name: 'Ahmed',
        invitees: [{ full_name: 'Sara' }],
        time: tuesdayAfternoon,
      },
    })
    await client.close()

    assert.isTrue(result.isError)
  })

  test("passes along a venue preference in the organiser's words", async ({ assert }) => {
    const client = await connect()
    const result = await client.callTool({
      name: 'create_meetup',
      arguments: {
        intent: 'dinner',
        venue_preference: '  spicy food ',
        organiser_name: 'Ahmed Abdalla',
        invitees: [{ full_name: 'Sara Khan' }],
        time: tuesdayAfternoon,
      },
    })
    const { tools } = await client.listTools()
    await client.close()

    const meetup = body(result)
    assert.equal(meetup.meetup.venue_preference, 'spicy food')
    const stored = await Meetup.findOrFail(meetup.meetup.meetup_id)
    assert.equal(stored.venuePreference, 'spicy food')
    const create = tools.find((tool) => tool.name === 'create_meetup')!
    const properties = create.inputSchema.properties as Record<string, unknown>
    assert.property(properties, 'venue_preference')
    // The description points assistants at it, not only the schema.
    assert.include(create.description, 'pass it as venue_preference')
    assert.notInclude(create.inputSchema.required ?? [], 'venue_preference')
  })

  test('takes an agreed start time instead of a window', async ({ assert }) => {
    const client = await connect()
    const result = await client.callTool({
      name: 'create_meetup',
      arguments: {
        organiser_name: 'Ahmed',
        invitees: [{ full_name: 'Sara' }],
        time: { timezone: 'America/New_York', start: '2026-12-01T16:00:00-05:00' },
      },
    })
    await client.close()

    assert.equal(body(result).meetup.time_label, 'Tue 1 Dec, 4pm Eastern')
  })

  test('rejects {case}')
    .with([
      {
        case: 'both a start time and a window',
        time: { ...tuesdayAfternoon, start: '2026-12-01T16:00:00-05:00' },
      },
      { case: 'neither a start time nor a window', time: { timezone: 'America/New_York' } },
      {
        case: 'a time zone that does not exist',
        time: { ...tuesdayAfternoon, timezone: 'Mars/Olympus' },
      },
      {
        case: 'a window that ends before it starts',
        time: {
          timezone: 'America/New_York',
          window: { earliest: '2026-12-01T17:00:00-05:00', latest: '2026-12-01T14:00:00-05:00' },
        },
      },
      { case: 'fields it does not know', time: { ...tuesdayAfternoon, mood: 'cosy' } },
    ])
    .run(async ({ assert }, { time }) => {
      const client = await connect()
      const result = await client.callTool({
        name: 'create_meetup',
        arguments: { organiser_name: 'Ahmed', invitees: [{ full_name: 'Sara' }], time },
      })
      await client.close()

      assert.isTrue(result.isError)
      assert.equal(
        await Meetup.query()
          .count('* as total')
          .first()
          .then((r) => r?.$extras.total),
        0
      )
    })
})

test.group('get_meetup', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('says who has not responded yet', async ({ assert }) => {
    const client = await connect()
    const created = body(
      await client.callTool({
        name: 'create_meetup',
        arguments: {
          organiser_name: 'Ahmed Abdalla',
          invitees: [{ full_name: 'Sara Khan' }, { full_name: 'Dev Patel' }],
          time: tuesdayAfternoon,
        },
      })
    )

    const meetup = body(
      await client.callTool({
        name: 'get_meetup',
        arguments: { meetup_id: created.meetup.meetup_id },
      })
    )
    await client.close()

    assert.equal(meetup.meetup.phase, 'gathering')
    assert.deepEqual(meetup.waiting_on, ['Ahmed Abdalla', 'Sara Khan', 'Dev Patel'])
    assert.equal(
      meetup.summary,
      "Waiting for Ahmed, Sara and Dev to add where they're coming from."
    )
  })

  test('reports an unknown meetup as not found', async ({ assert }) => {
    const client = await connect()
    const result = await client.callTool({
      name: 'get_meetup',
      arguments: { meetup_id: 'not-a-real-id' },
    })
    await client.close()

    assert.isTrue(result.isError)
    assert.equal(body(result).code, 'not_found')
  })
})

test.group('Organiser starting point', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('create_meetup can take where the organiser is coming from', async ({ assert }) => {
    const client = await connect()
    const created = body(
      await client.callTool({
        name: 'create_meetup',
        arguments: {
          organiser_name: 'Ahmed Abdalla',
          invitees: [{ full_name: 'Sara Khan' }, { full_name: 'Dev Patel' }],
          time: tuesdayAfternoon,
          organiser_origin: { address: 'North Attleboro' },
        },
      })
    )
    const meetup = body(
      await client.callTool({
        name: 'get_meetup',
        arguments: { meetup_id: created.meetup.meetup_id },
      })
    )
    await client.close()

    assert.deepEqual(meetup.waiting_on, ['Sara Khan', 'Dev Patel'])
    assert.equal(meetup.viewer.starting_point.label, 'North Attleboro, MA')
  })

  test('the organiser can start from "Somerville MA"', async ({ assert }) => {
    const client = await connect()
    const created = body(
      await client.callTool({
        name: 'create_meetup',
        arguments: {
          organiser_name: 'Ahmed',
          invitees: [{ full_name: 'Sara' }],
          time: tuesdayAfternoon,
          organiser_origin: { address: 'Somerville MA' },
        },
      })
    )
    const meetup = body(
      await client.callTool({
        name: 'get_meetup',
        arguments: { meetup_id: created.meetup.meetup_id },
      })
    )
    await client.close()

    assert.equal(meetup.viewer.starting_point.label, 'Somerville, MA')
  })

  test('a travel mode is not taken for now (every trip is by car), and nothing is created', async ({
    assert,
  }) => {
    const client = await connect()
    const result = await client.callTool({
      name: 'create_meetup',
      arguments: {
        organiser_name: 'Ahmed',
        invitees: [{ full_name: 'Sara' }],
        time: tuesdayAfternoon,
        organiser_origin: { address: 'Somerville MA', travel_mode: 'walking' },
      },
    })
    await client.close()

    assert.isTrue(result.isError)
    assert.equal(
      await Meetup.query()
        .count('* as total')
        .first()
        .then((r) => r?.$extras.total),
      0
    )
  })

  test('an address that cannot be found is reported, and nothing is created', async ({
    assert,
  }) => {
    const client = await connect()
    const result = await client.callTool({
      name: 'create_meetup',
      arguments: {
        organiser_name: 'Ahmed',
        invitees: [{ full_name: 'Sara' }],
        time: tuesdayAfternoon,
        organiser_origin: { address: 'Atlantis' },
      },
    })
    await client.close()

    assert.isTrue(result.isError)
    assert.equal(body(result).code, 'invalid_input')
    assert.equal(
      await Meetup.query()
        .count('* as total')
        .first()
        .then((r) => r?.$extras.total),
      0
    )
  })
})
