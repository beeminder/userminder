const base = 'https://www.beeminder.com'
const authorize = base + '/apps/authorize'

// The private raplet checks admin access on every request. Probe it before
// enabling clipboard monitoring, without looking up an actual user's address.
const adminCheck = 'userminder@example.invalid'

class BeeminderError extends Error {
  constructor(status) {
    super('Beeminder request failed')
    this.status = status
  }
}

function beeminder({ clientId, clientSecret, redirectUri, request = fetch }) {
  const client = { client_id: clientId, redirect_uri: redirectUri }

  function loginUrl(state) {
    const params = new URLSearchParams({
      ...client, state, response_type: clientSecret ? 'code' : 'token'
    })
    return authorize + '?' + params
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
    if (!Array.isArray(data) || data.length !== emails.length ||
        data.some((entry, i) => entry?.email_given !== emails[i].toLowerCase())) {
      throw new BeeminderError(502)
    }
    return data
  }

  async function signIn(query) {
    // Choose the grant at configuration time. A code client must never
    // accept a bearer token supplied directly in the callback.
    let token = query.access_token
    if (clientSecret) {
      if (typeof query.code !== 'string' || !query.code) throw new BeeminderError(400)
      const body = new URLSearchParams({
        ...client, client_secret: clientSecret,
        grant_type: 'authorization_code', code: query.code
      })
      const result = await json(authorize, { method: 'POST', body })
      token = result.access_token
    }
    if (typeof token !== 'string' || !token || /\s/.test(token)) throw new BeeminderError(400)

    const { username } = await get('/api/v1/users/me.json', token)
    if (!username || typeof username !== 'string') throw new BeeminderError(502)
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
