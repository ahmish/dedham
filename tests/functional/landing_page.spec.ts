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

  test('step 1 has an install button that adds Dedham to any assistant', async ({ assert }) => {
    const html = await fetch(`${baseUrl}/`).then((r) => r.text())

    assert.include(html, '<script src="https://install.apicommons.org/button.js" async></script>')
    assert.include(html, 'label="Add Dedham to your assistant"')
    const config = html.match(/<mcp-install-button\s+config="([^"]+)"/)?.[1]
    assert.isDefined(config)
    // The button's own server shape, base64url-encoded: the open /mcp endpoint.
    const server = JSON.parse(Buffer.from(config!, 'base64url').toString())
    assert.equal(server.name, 'dedham')
    assert.deepEqual(server.remote, { type: 'http', url: `${env.get('APP_URL')}/mcp` })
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
