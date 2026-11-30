import { assert } from '@japa/assert'
import { apiClient } from '@japa/api-client'
import { shieldApiClient } from '@adonisjs/shield/plugins/api_client'
import { sessionApiClient } from '@adonisjs/session/plugins/api_client'
import app from '@adonisjs/core/services/app'
import type { Config } from '@japa/runner/types'
import { browserClient } from '@japa/browser-client'
import { chromium, type Browser } from 'playwright'
import { pluginAdonisJS } from '@japa/plugin-adonisjs'
import { dbAssertions } from '@adonisjs/lucid/plugins/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { sessionBrowserClient } from '@adonisjs/session/plugins/browser_client'

/**
 * This file is imported by the "bin/test.ts" entrypoint file
 */

/**
 * Configure Japa plugins in the plugins array.
 * Learn more - https://japa.dev/docs/runner-config#plugins-optional
 */
export const plugins: Config['plugins'] = [
  assert(),
  pluginAdonisJS(app),
  apiClient(),
  sessionApiClient(app),
  shieldApiClient(),
  dbAssertions(app),
  browserClient({
    runInSuites: ['browser'],
    // CHROMIUM_PATH points at an existing Chromium when Playwright's own
    // download isn't installed (e.g. a sandbox with a preinstalled browser).
    launcher: (options) =>
      chromium.launch({ ...options, executablePath: process.env.CHROMIUM_PATH || undefined }),
  }),
  sessionBrowserClient(app),
]

/**
 * Configure lifecycle function to run before and after all the
 * tests.
 *
 * The setup functions are executed before all the tests
 * The teardown functions are executed after all the tests
 */
export const runnerHooks: Required<Pick<Config, 'setup' | 'teardown'>> = {
  setup: [() => testUtils.db().migrate()],
  teardown: [],
}

/**
 * Configure suites by tapping into the test suite instance.
 * Learn more - https://japa.dev/docs/test-suites#lifecycle-hooks
 */
export const configureSuite: Config['configureSuite'] = (suite) => {
  if (suite.name === 'browser') {
    // Close every browser context a test opened (tests open extra ones for
    // other devices). A meetup page left open keeps polling the server, and
    // the server can't finish closing while it holds connections, so the run
    // would hang after the last test.
    suite.onGroup((group) => {
      group.each.teardown(async (test) => {
        const browser = (test.context as unknown as { browser?: Browser }).browser
        await Promise.all((browser?.contexts() ?? []).map((context) => context.close()))
      })
    })
  }
  if (['browser', 'functional', 'e2e'].includes(suite.name)) {
    return suite.setup(() => testUtils.httpServer().start())
  }
}
