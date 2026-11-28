import { test } from '@japa/runner'
import env from '#start/env'

const baseUrl = `http://${env.get('HOST')}:${env.get('PORT')}`

test.group('Landing page', () => {
  test('explains the product and how it works', async ({ assert }) => {
    const response = await fetch(`${baseUrl}/`)
    const html = await response.text()

    assert.equal(response.status, 200)
    assert.include(html, '<title>Meetup Agent</title>')
    assert.include(html, 'Find a fair place to meet')
    assert.include(html, 'How it works')
    assert.include(html, 'Early prototype')
  })

  test('carries no starter-kit branding', async ({ assert }) => {
    const html = await fetch(`${baseUrl}/`).then((r) => r.text())
    assert.notInclude(html, 'AdonisJS')
  })

  test('shows a friendly page for links that do not exist', async ({ assert }) => {
    const response = await fetch(`${baseUrl}/m/not-a-real-token`)
    const html = await response.text()

    assert.equal(response.status, 404)
    assert.include(html, 'This link doesn')
    assert.notInclude(html, 'AdonisJS')
  })
})
