const qual = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const setupExpress = require('../server')

const origin = 'https://userminder.example'
const redirectUri = origin + '/auth/callback'
const provider = 'https://www.beeminder.com'
const token = 'test-bearer-token'
const emails = ['Taylor+test@example.com', 'unknown@example.org']

for (const args of [[], ['-web']]) {
  qual(['node server.js', ...args].join(' ') + ' accepts traffic on all IPv4 interfaces', async t => {
    const server = setupExpress.start(args, 0)
    t.after(() => server.close())
    await once(server, 'listening')
    assert.equal(server.address().address, '0.0.0.0')
  })
}

qual('desktop mode keeps the clipboard app on loopback', async t => {
  const server = setupExpress.start(['-desktop'], 0)
  t.after(() => server.close())
  await once(server, 'listening')
  assert.ok(['127.0.0.1', '::1'].includes(server.address().address))
})

async function fixture(t, options = {}) {
  const calls = []
  let now = 0
  let failure
  async function request(url, { method, headers, body }) {
    calls.push({ url: new URL(url), method, headers, body })
    if (failure) return new Response('private upstream message', { status: failure })
    if (method === 'POST') return Response.json({ access_token: token })
    if (url === provider + '/api/v1/users/me.json') return Response.json({ username: 'admin' })
    const users = new URL(url).searchParams.getAll('users[]')
    return Response.json(users.map(email => ({ email_given: email.toLowerCase() })))
  }
  const app = setupExpress({
    clientId: 'test-id', clientSecret: 'test-secret', redirectUri, request, now: () => now,
    ...options
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())

  function send(path, cookie = '', body, from = origin) {
    return fetch('http://127.0.0.1:' + server.address().port + path, {
      method: body ? 'POST' : 'GET', redirect: 'manual',
      headers: { cookie, origin: from, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
  }

  async function login() {
    const response = await send('/auth/login', '', {})
    const url = new URL(response.headers.get('location'))
    assert.equal(url.origin + url.pathname, provider + '/apps/authorize')
    assert.equal(url.searchParams.get('client_id'), 'test-id')
    assert.equal(url.searchParams.get('redirect_uri'), redirectUri)
    assert.equal(url.searchParams.has('client_secret'), false)
    const state = url.searchParams.get('state')
    assert.ok(state)
    const cookie = sessionCookie(response)
    return {
      type: url.searchParams.get('response_type'), cookie,
      callback: (query = 'code=sample', browser = cookie) =>
        send('/auth/callback?state=' + state + '&' + query, browser)
    }
  }

  return { send, calls, login, advance: ms => now += ms, fail: status => failure = status }
}

function sessionCookie(response) {
  const value = response.headers.getSetCookie().at(-1)
  assert.match(value, /^__Host-userminder=/)
  assert.match(value, /; HttpOnly/)
  assert.match(value, /; Secure/)
  assert.match(value, /; SameSite=Lax/)
  assert.ok(!value.includes(token))
  return value.split(';')[0]
}

qual('exchange the code on the server, verify admin access and keep the token out of lookups', async t => {
  const { send, calls, login } = await fixture(t)
  const { type, cookie, callback } = await login()
  assert.equal(type, 'code')
  assert.equal((await send('/dossier', cookie, { emails })).status, 401)
  const response = await callback('code=sample&username=spoofed')
  const session = sessionCookie(response)
  assert.notEqual(session, cookie)
  assert.equal(response.headers.get('location'), '/')
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].url.href, provider + '/apps/authorize')
  assert.deepEqual(Object.fromEntries(calls[0].body), {
    client_id: 'test-id', client_secret: 'test-secret', grant_type: 'authorization_code',
    redirect_uri: redirectUri, code: 'sample'
  })
  assert.equal(calls[1].url.pathname, '/api/v1/users/me.json')
  assert.equal(calls[2].url.pathname, '/api/private/raplet.json')
  assert.deepEqual(await (await send('/session', session)).json(), { username: 'admin' })
  const data = await send('/dossier', session, { emails })
  assert.equal(data.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await data.json(), emails.map(email => ({ email_given: email.toLowerCase() })))
  assert.deepEqual(calls[3].url.searchParams.getAll('users[]'), emails)
  for (const call of calls.slice(1)) {
    assert.equal(call.headers.Authorization, 'Bearer ' + token)
    assert.equal(call.url.href.includes(token), false)
  }
  assert.equal((await send('/auth/logout', session, {})).status, 303)
  assert.equal((await send('/dossier', session, { emails })).status, 401)
})

qual('the documented token callback is available only for client-ID-only setups', async t => {
  const { login, send } = await fixture(t, { clientSecret: '' })
  const { type, callback } = await login()
  assert.equal(type, 'token')
  const response = await callback('access_token=' + token + '&username=spoofed')
  assert.equal(response.headers.get('location'), '/')
  assert.deepEqual(await (await send('/session', sessionCookie(response))).json(), { username: 'admin' })
  const codeClient = await fixture(t)
  const attempt = await codeClient.login()
  const downgrade = await attempt.callback('access_token=' + token)
  assert.equal(downgrade.headers.get('location'), '/#failed')
  assert.equal(codeClient.calls.length, 0)
})

qual('one-use state is bound to the initiating browser and expires', async t => {
  const { send, login, calls, advance } = await fixture(t)
  const first = await login()
  const other = await login()
  assert.equal((await send('/auth/callback?code=abc', first.cookie)).headers.get('location'), '/#expired')
  assert.equal((await first.callback('code=abc', other.cookie)).headers.get('location'), '/#expired')
  assert.equal((await first.callback('error=access_denied')).headers.get('location'), '/#denied')
  assert.equal((await first.callback()).headers.get('location'), '/#expired')
  advance(10 * 60_000)
  assert.equal((await other.callback()).headers.get('location'), '/#expired')
  assert.equal(calls.length, 0)
  const attempt = await login()
  const responses = await Promise.all([attempt.callback(), attempt.callback()])
  assert.deepEqual(responses.map(r => r.headers.get('location')).sort(), ['/', '/#expired'])
})

qual('a non-admin cannot establish a session', async t => {
  const { login, send } = await fixture(t, {
    request: async url => url.includes('/raplet.json?')
      ? new Response(null, { status: 401 })
      : Response.json({ username: 'user', access_token: token })
  })
  const { cookie, callback } = await login()
  assert.equal((await callback()).headers.get('location'), '/#admin')
  assert.deepEqual(await (await send('/session', cookie)).json(), { username: null })
})

qual('reject anonymous, legacy, malformed and cross-origin lookups', async t => {
  const { login, send, calls } = await fixture(t)
  assert.equal((await send('/dossier?email=test&token=old')).status, 404)
  assert.equal((await send('/dossier', '', { emails, token })).status, 401)
  const session = sessionCookie(await (await login()).callback())
  for (const emails of [[], [null], ['not an email'], ['a@b.co&x=1'], Array(11).fill('a@b.co')]) {
    assert.equal((await send('/dossier', session, { emails })).status, 400)
  }
  const externalLogin = await send('/auth/login', '', {}, 'https://example.org')
  assert.equal(externalLogin.headers.get('location'), '/#origin')
  assert.equal(externalLogin.headers.get('set-cookie'), null)
  for (const path of ['/auth/logout', '/dossier']) {
    assert.equal((await send(path, session, { emails }, 'https://example.org')).status, 403)
  }
  assert.equal(calls.length, 3)
})

qual('transient errors allow retry, revocation and timeout both end access', async t => {
  const { send, login, advance, fail } = await fixture(t)
  const session = sessionCookie(await (await login()).callback())
  fail(500)
  const error = await send('/dossier', session, { emails })
  assert.equal(error.status, 502)
  assert.doesNotMatch(await error.text(), /private upstream message/)
  fail(null)
  assert.equal((await send('/dossier', session, { emails })).status, 200)
  fail(401)
  assert.equal((await send('/dossier', session, { emails })).status, 401)
  assert.deepEqual(await (await send('/session', session)).json(), { username: null })
  fail(null)
  const next = sessionCookie(await (await login()).callback())
  advance(12 * 60 * 60_000)
  assert.equal((await send('/dossier', next, { emails })).status, 401)
})

qual('missing and unsafe configuration fail closed', async t => {
  const { send, calls } = await fixture(t, { clientId: '' })
  assert.equal((await send('/auth/login', '', {})).headers.get('location'), '/#setup')
  assert.equal(calls.length, 0)
  assert.throws(() => setupExpress({ redirectUri: 'http://userminder.example/auth/callback' }))
})

for (const clientSecret of ['test-secret', '']) {
  const grant = clientSecret ? 'code' : 'token'
  qual(`reject ambiguous ${grant} callbacks before contacting Beeminder`, async t => {
    const { calls, login } = await fixture(t, { clientSecret })
    for (const query of ['code=sample&access_token=other', 'error=&code=sample', 'error=&access_token=other']) {
      const { callback } = await login()
      const response = await callback(query)
      assert.equal(response.headers.get('location'), '/#failed')
      assert.equal(calls.length, 0)
      assert.equal((await callback(query)).headers.get('location'), '/#expired')
    }
  })
}

qual('a signed-in lookup accepts only extracted addresses, never credentials or the pasted message', async t => {
  const { send, login, calls } = await fixture(t)
  const session = sessionCookie(await (await login()).callback())
  for (const extra of [{ token }, { auth_token: token }, { text: 'entire support message' }]) {
    const response = await send('/dossier', session, { emails, ...extra })
    assert.equal(response.status, 400)
  }
  assert.equal(calls.length, 3)
})

qual('a malformed or mismatched dossier cannot be displayed as a different user', async t => {
  const { send, login } = await fixture(t, {
    request: async url => {
      if (url.includes('/raplet.json?')) {
        const email = new URL(url).searchParams.get('users[]')
        const records = {
          [emails[0]]: { email_given: emails[1] },
          [emails[1]]: { email_given: emails[1], username: null }
        }
        return Response.json([records[email] ?? { email_given: email }])
      }
      return Response.json({ username: 'admin', access_token: token })
    }
  })
  const session = sessionCookie(await (await login()).callback())
  for (const email of emails) {
    const response = await send('/dossier', session, { emails: [email] })
    assert.equal(response.status, 502)
  }
})
