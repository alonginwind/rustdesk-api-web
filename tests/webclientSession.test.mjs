import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../src/utils/webclient.js', import.meta.url), 'utf8')
const openFunction = source.slice(
  source.indexOf('export const toWebClientLink ='),
  source.indexOf('export async function getPeerSlat'),
).replace('export const toWebClientLink =', 'globalThis.openClient =')

function fixture (options = {}) {
  const config = {
    id_server: 'rustdesk.example.com:21116', relay_server: 'rustdesk.example.com:21117',
    api_server: 'https://rustdesk.example.com', key: 'fixture-public-key',
    ...options.config,
  }
  const storage = new Map([
    ['access_token', 'fixture-session'], ['option:local:access_token', 'old-account'],
    ['option:local:user_info', JSON.stringify({ name: 'previous-user' })],
  ])
  if (options.noToken) storage.delete('access_token')
  const alerts = []
  const requests = []
  const popup = {
    opener: {}, closed: false,
    close () { this.closed = true },
    location: { replace (url) { popup.url = url } },
  }
  const context = {
    URL, AbortController, setTimeout, clearTimeout,
    app: { setting: { rustdeskConfig: config } },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    window: {
      location: { origin: 'https://rustdesk.example.com' },
      open: () => options.blocked ? null : popup,
    },
    ElMessageBox: { alert: async message => alerts.push(message) },
    fetch: async (url, request) => {
      requests.push({ url, ...request })
      if (options.networkError) throw new Error('Network unavailable')
      if (options.switchAccount) storage.set('access_token', 'new-account-session')
      return {
        ok: !options.expired,
        json: async () => options.invalidUser ? {} : { name: 'alice', status: 1, info: {} },
      }
    },
  }
  vm.createContext(context)
  vm.runInContext(openFunction, context)
  return { context, storage, alerts, requests, popup, config }
}

test('opening Web Client validates the session and synchronizes login and server settings', async () => {
  const f = fixture()
  await f.context.openClient({ id: '123456' })
  assert.equal(f.requests[0].url, 'https://rustdesk.example.com/api/user/info')
  assert.equal(f.requests[0].headers.Authorization, 'Bearer fixture-session')
  assert.equal(f.requests[0].redirect, 'error')
  assert.equal(f.storage.get('option:local:access_token'), 'fixture-session')
  assert.equal(JSON.parse(f.storage.get('option:local:user_info')).name, 'alice')
  for (const [key, value] of Object.entries({
    'custom-rendezvous-server': f.config.id_server, 'relay-server': f.config.relay_server,
    'api-server': f.config.api_server, key: f.config.key,
  })) assert.equal(f.storage.get(key), value)
  assert.equal(f.popup.url, 'https://rustdesk.example.com/webclient/#/123456')
  assert(!f.popup.url.includes('fixture-session'))
  assert.equal(f.popup.opener, null)
  assert.equal(f.alerts.length, 0)
})

for (const [name, options] of [
  ['expired session', { expired: true }],
  ['missing backend login', { noToken: true }],
  ['different API origin', { config: { api_server: 'https://other.example.com' } }],
  ['blocked popup', { blocked: true }],
  ['malformed user response', { invalidUser: true }],
  ['network failure', { networkError: true }],
  ['account changed during validation', { switchAccount: true }],
]) {
  test(`${name} does not launch an authenticated Web Client`, async () => {
    const f = fixture(options)
    await f.context.openClient({ id: '123456' })
    assert.equal(f.popup.url, undefined)
    assert.equal(f.storage.has('option:local:access_token'), false)
    assert.equal(f.storage.has('option:local:user_info'), false)
    assert.equal(f.alerts.length, 1)
    if (options.config || options.noToken || options.blocked) assert.equal(f.requests.length, 0)
    if (options.switchAccount) assert.equal(f.storage.get('access_token'), 'new-account-session')
  })
}

test('backend logout clears the synchronized Web Client credentials', () => {
  const f = fixture()
  const auth = readFileSync(new URL('../src/utils/auth.js', import.meta.url), 'utf8')
  vm.runInContext(auth.replaceAll('export function ', 'function '), f.context)
  f.context.removeToken()
  assert.equal(f.storage.has('access_token'), false)
  assert.equal(f.storage.has('option:local:access_token'), false)
  assert.equal(f.storage.has('option:local:user_info'), false)
})
