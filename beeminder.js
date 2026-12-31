const assert = require('node:assert/strict')
const base = 'https://www.beeminder.com'
const authorize = base + '/apps/authorize'

// The private raplet checks admin access on every request. Probe it before
// enabling clipboard monitoring, without looking up an actual user's address.
const adminCheck = 'userminder@example.invalid'

class BeeminderError extends Error {
  constructor(status) {
    super('Request to Beeminder failed.')
    this.status = status
  }
}

function beeminder({ clientId, clientSecret, redirectUri, request = fetch }) {
  const client = { client_id: clientId, redirect_uri: redirectUri }
  const response_type = clientSecret ? 'code' : 'token'

  function loginUrl(state) {
    return authorize + '?' + new URLSearchParams({ ...client, state, response_type })
  }

  async function json(url, options) {
    const response = await request(url, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(12000)
    })
    if (!response.ok) throw new BeeminderError(response.status)
    return response.json()
  }

/* --------- helper: call Beeminder API ------------------------------------- */
  // simple Beeminder proxy
  function get(path, token) {
    return json(base + path, { headers: { Authorization: 'Bearer ' + token } })
  }

  async function getDossier(emails, token) {
    const params = new URLSearchParams()
    for (const email of emails) params.append('users[]', email)
    const data = await get('/api/private/raplet.json?' + params, token)
    // Safety check for malformed data
    assert(Array.isArray(data) && data.length === emails.length)
    data.forEach(({ email_given, username }, i) => {
      assert(email_given === emails[i].toLowerCase())
      assert(username === undefined || (typeof username === 'string' && username.length))
    })
    return data
  }

  async function exchange(code) {
    const body = new URLSearchParams({
      ...client, client_secret: clientSecret, grant_type: 'authorization_code', code
    })
    const result = await json(authorize, { method: 'POST', body })
    return result.access_token
  }

  async function signIn(query) {
    assert(Object.hasOwn(query, 'code') === (response_type === 'code'))
    assert(Object.hasOwn(query, 'access_token') === (response_type === 'token'))
    const credential = query.code ?? query.access_token
    assert(typeof credential === 'string' && /^\S+$/.test(credential))
    const token = clientSecret ? await exchange(credential) : credential
    assert(typeof token === 'string' && /^\S+$/.test(token))
    const { username } = await get('/api/v1/users/me.json', token)
    assert(typeof username === 'string' && username.length)
    try {
      await getDossier([adminCheck], token)
    } catch (error) {
      if (error.status === 401) throw new BeeminderError(403)
      throw error
    }
    return { token, username }
  }

  return { loginUrl, signIn, getDossier }
}

module.exports = beeminder
