import { test } from '@japa/runner'
import env from '#start/env'

const baseUrl = `http://${env.get('HOST')}:${env.get('PORT')}`

test.group('Landing page', () => {
  test('explains the product and how it works', async ({ assert }) => {
    const response = await fetch(`${baseUrl}/`)
    const html = await response.text()

    assert.equal(response.status, 200)
    assert.include(html, '<title>Dedham</title>')
    assert.include(html, 'Find a fair place to meet')
    assert.include(html, 'How it works')
    assert.include(html, 'Early prototype')
    assert.include(html, 'href="https://github.com/ahmish/dedham"')
  })

  test('"Get started" opens the page for planning a meetup on the web', async ({ assert }) => {
    const html = await fetch(`${baseUrl}/`).then((r) => r.text())

    assert.match(
      html,
      /<a href="\/create" class="btn btn--primary landing__start">Get started<\/a>/
    )
    assert.notInclude(html, 'mcp-install-button')
    assert.notInclude(html, 'install.apicommons.org')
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
