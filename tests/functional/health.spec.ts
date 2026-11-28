import { test } from '@japa/runner'
import env from '#start/env'

const baseUrl = `http://${env.get('HOST')}:${env.get('PORT')}`

test.group('Health check', () => {
  test('GET /health returns ok without touching the database', async ({ assert }) => {
    const response = await fetch(`${baseUrl}/health`)

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { status: 'ok' })
  })
})
