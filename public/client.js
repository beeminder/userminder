// Initialise
const clipboard = document.getElementById('clipboard')
const statusText = document.getElementById('email_span')
const results = document.getElementById('userinfo')
const clearText = document.getElementById('clear-text')
const clearAll = document.getElementById('clear-all')
const tips = document.getElementById('tips')
const account = document.getElementById('account')
const lookup = document.getElementById('lookup')
const signin = document.getElementById('signin')
const notice = document.getElementById('notice')

const messages = {
  setup: 'Sign-in needs a Beeminder app. Set BEEMINDER_CLIENT_ID on the server and restart it.',
  origin: 'Open Userminder at the address registered for this Beeminder app.',
  denied: 'You declined access. You can sign in again when you’re ready.',
  expired: 'This sign-in attempt expired. Please try again.',
  failed: 'Couldn’t verify your Beeminder account. Please try signing in again.',
  admin: 'This tool requires a Beeminder admin account.',
  ended: 'Your session ended. Sign in again to continue.',
  offline: 'Couldn’t connect to Userminder. Reload the page to try again.'
}

// Simple in-memory store: use this to keep track of what email addresses we've
// already looked up and don't re-add them to the page.
const seen = new Set()
let inputTimer
let clipboardTimer

function updateCount() {
  document.getElementById('count').textContent = seen.size || ''
  document.getElementById('empty').hidden = seen.size > 0
  clearAll.hidden = !seen.size
}

function reset() {
  clearTimeout(inputTimer)
  clipboard.value = ''
  clearText.hidden = true
  statusText.textContent = '(no email address found yet)'
  results.replaceChildren()
  seen.clear()
  updateCount()
}

function showSignIn(message) {
  clearInterval(clipboardTimer)
  reset()
  lookup.hidden = account.hidden = true
  signin.hidden = false
  notice.hidden = !message
  notice.textContent = message || ''
}

function formatDossier(row, doss, email) {
  const title = row.querySelector('h3')
  const address = row.querySelector('.email')
  if (doss.username === undefined) {
    row.className = 'unknown'
    title.textContent = doss.email_given + ' → NOT A BEEMINDER USER'
    address.remove()
  } else {
    row.className = doss.subscription ? 'vip' : doss.is_payer ? 'prio2' : 'prio3'
    const link = document.createElement('a')
    link.href = 'https://www.beeminder.com/' + encodeURIComponent(doss.username)
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.title = JSON.stringify(doss) // show the full JSON on hover
    link.textContent = doss.username
    title.replaceChildren(link)
    if (doss.email && email.toLowerCase() !== doss.email.toLowerCase()) {
      address.textContent = email + ' → ' + doss.email
    }
    row.querySelector('dl').hidden = false
    row.querySelector('.plan').textContent = doss.subscription || (doss.is_payer ? 'Payer' : 'Free')
    row.querySelector('.pledged').textContent = `$${doss.pledged}` // note intentional double dollar sign
    row.querySelector('.since').textContent = `since ${doss.since}`
  }

  // Add collapsible raw JSON section (inline)
  const raw = row.querySelector('.raw')
  raw.hidden = false
  raw.querySelector('pre').textContent = JSON.stringify(doss, null, 2)
  raw.ontoggle = () => {
    raw.querySelector('summary').textContent = raw.open ? '[hide json]' : '[raw json]'
  }
}

function showFailure(row, email) {
  row.className = 'error-message'
  row.querySelector('h3').textContent = 'Couldn’t look up this address.'
  const retry = document.createElement('button')
  retry.className = 'retry'
  retry.textContent = 'Try again'
  retry.onclick = () => {
    retry.remove()
    row.className = 'pending'
    row.querySelector('h3').textContent = 'Looking up…'
    getDossiers([[email, row]])
  }
  row.querySelector('.identity').append(retry)
}

async function getDossiers(entries) {
  // Keep requests short enough for Beeminder's GET endpoint.
  for (let i = 0; i < entries.length; i += 10) {
    const batch = entries.slice(i, i + 10).filter(([, row]) => row.isConnected)
    if (!batch.length) continue
    try {
      const response = await fetch('/dossier', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emails: batch.map(([email]) => email) })
      })
      if (response.status === 401) return showSignIn(messages.ended)
      if (!response.ok) throw new Error()
      const data = await response.json()
      batch.forEach(([email, row], index) => {
        if (row.isConnected) formatDossier(row, data[index], email)
      })
    } catch {
      for (const [email, row] of batch) {
        if (row.isConnected) showFailure(row, email)
      }
    }
  }
}

// Take a string and return all email addresses found in it
function extract_emails(s) {
  const erx = /(?<![\w.+-])[\w.+-]+@[\w.-]+\.[a-z]+(?![\w-])/gi
  const unique = new Map()
  for (const email of s.match(erx) || []) {
    const key = email.toLowerCase()
    if (email.length <= 254 && !unique.has(key)) unique.set(key, email)
  }
  return [...unique.values()]
}

function processInput() {
  const emails = extract_emails(clipboard.value)
  statusText.textContent = emails.length > 1 ? `${emails.length} emails: ${emails.join(', ')}`
    : emails[0] || '(no email address found yet)'

  // Process each new email
  const entries = []
  const fragment = document.createDocumentFragment()
  for (const email of emails) {
    const key = email.toLowerCase()
    if (seen.has(key)) continue
    const row = document.getElementById('result').content.firstElementChild.cloneNode(true)
    row.className = 'pending'
    row.querySelector('h3').textContent = 'Looking up…'
    row.querySelector('.email').textContent = email
    // Add close button (Codebuff's code here)
    row.querySelector('.close-btn').onclick = () => {
      row.remove()
      // Remove from seen so email can be processed again
      seen.delete(key)
      updateCount()
    }
    seen.add(key)
    entries.push([email, row])
    fragment.append(row)
  }
  results.prepend(fragment)
  updateCount()
  if (entries.length) getDossiers(entries)
}

clipboard.oninput = event => {
  clearTimeout(inputTimer)
  clearText.hidden = !clipboard.value
  if (event.inputType === 'insertFromPaste') processInput()
  else inputTimer = setTimeout(processInput, 400)
}
clearText.onclick = () => {
  clearTimeout(inputTimer)
  clipboard.value = ''
  clearText.hidden = true
  processInput()
  clipboard.focus()
}
clearAll.onclick = () => {
  reset()
  clipboard.focus()
}
account.onsubmit = () => {
  clearInterval(clipboardTimer)
  reset()
}

document.addEventListener('click', event => {
  if (!tips.contains(event.target)) tips.open = false
})
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && tips.open) {
    tips.open = false
    tips.querySelector('summary').focus()
  }
})

// This is what runs when the page loads
async function start() {
  const reason = location.hash.slice(1)
  if (reason) history.replaceState(null, '', '/')
  try {
    const response = await fetch('/session')
    if (!response.ok) throw new Error()
    const { username } = await response.json()
    if (!username) return showSignIn(Object.hasOwn(messages, reason) ? messages[reason] : '')
    document.getElementById('username').textContent = username
    account.hidden = lookup.hidden = false
    if (matchMedia('(pointer: fine)').matches) clipboard.focus()
    if (window.desktop) {
      let last
      clipboardTimer = setInterval(async () => {
        const text = await window.desktop.readClipboard()
        if (lookup.hidden || typeof text !== 'string' || text === last) return
        last = clipboard.value = text
        clearText.hidden = !text
        processInput()
      }, 1000)
    }
  } catch {
    showSignIn(messages.offline)
  }
}

window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload()
})
start()
