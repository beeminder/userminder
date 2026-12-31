// Initialise
const clipboard = document.getElementById('clipboard')
const statusText = document.getElementById('email_span')
const noEmail = statusText.textContent
const results = document.getElementById('userinfo')
// const clearText = document.getElementById('clear-text')
// const clearAll = document.getElementById('clear-all')
const tips = document.getElementById('tips')
const account = document.getElementById('account')
const signin = document.getElementById('signin')
const notice = document.getElementById('notice')

const loginMessages = {
  // The server needs a Beeminder client ID and a restart.
  setup: 'ERROR 542: In servitore BEEMINDER_CLIENT_ID constitue et servitorem rursus excita.',
  // Open Userminder at the address registered with Beeminder.
  origin: 'ERROR 543: Aperi Userminder ad inscriptionem apud Beeminder descriptam.',
  // Authorization was declined. The user can try again.
  denied: 'ERROR 544: Aditum negavisti. Iterum intrare potes.',
  // The sign-in attempt expired. Start again.
  expired: 'ERROR 545: Tempus intrandi praeteriit. Iterum conare.',
  // Beeminder could not verify the account.
  failed: 'ERROR 546: Ratio tua apud Beeminder comprobari non potuit. Iterum conare.',
  // Only Beeminder admins can look up users.
  admin: 'ERROR: You don\'t seem to be a Beeminder admin.',
  // The session ended. Sign back in.
  ended: 'ERROR 547: You got logged out somehow.',
  // Userminder is unreachable. Reload the page.
  offline: 'ERROR: Lost connection to Userminder. Reload?'
}

const messages = {
  // A lookup is in progress.
  pending: 'Searching…',
  // The lookup failed for this address.
  error: 'Lookup failed.',
  // The user has payment information on file.
  payer: '$',
  // The user has no subscription or payment information.
  free: 'NO PAYMENT METHOD'
}

// ---------------------------------- 80chars --------------------------------->
// Global variable w/ currently extracted email address (email address we see)
var seemail = ''

// Simple in-memory store: use this to keep track of what email addresses we've
// already looked up and don't re-add them to the page.
const seen = new Map()
let previous = new Set()
let inputTimer
let clipboardTimer

function dismiss(entry) {
  entry.row.remove()
  // Remove from seen so email can be processed again
  seen.delete(entry.key)
  previous.delete(entry)
}

function pruneMisses() {
  for (const entry of seen.values()) {
    if (subsumed(entry)) dismiss(entry)
  }
  updateCount()
}

function updateCount() {
  document.getElementById('count').textContent = seen.size
  document.getElementById('empty').hidden = seen.size > 0
  document.getElementById('dossiers').hidden = !seen.size
  // clearAll.disabled = !seen.size
}

function clearInput() {
  clearTimeout(inputTimer)
  previous.clear()
  clipboard.value = ''
  seemail = ''
  // clearText.disabled = true
  statusText.textContent = noEmail
}

function reset() {
  clearInput()
  results.replaceChildren()
  seen.clear()
  updateCount()
}

function showSignIn(message = '') {
  clearInterval(clipboardTimer)
  reset()
  clipboard.disabled = true
  account.hidden = true
  document.getElementById('username').textContent = ''
  signin.hidden = false
  signin.querySelector('button').disabled = false
  notice.textContent = message
}

function formatDossier(row, doss, email) {
  const title = row.querySelector('h3')
  title.lang = 'en'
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
    const plan = row.querySelector('.plan')
    plan.lang = doss.subscription ? 'en' : 'la'
    plan.textContent = doss.subscription || (doss.is_payer ? messages.payer : messages.free)
    row.querySelector('.pledged').textContent = `$${doss.pledged}`  // note intentional double dollar sign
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

function progress(row, failed) {
  row.className = failed ? 'error-message' : 'pending'
  const title = row.querySelector('h3')
  title.lang = 'la'
  title.textContent = failed ? messages.error : messages.pending
  row.querySelector('.retry').hidden = !failed
}

async function getDossiers(entries) {
  for (let i = 0; i < entries.length; i += batchSize) {
    const batch = entries.slice(i, i + batchSize).filter(({ row }) => row.isConnected)
    if (!batch.length) continue
    let data
    try {
      const response = await fetch('/dossier', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emails: batch.map(entry => entry.email) })
      })
      if (response.status === 401) return showSignIn(loginMessages.ended)
      if (!response.ok) throw new Error(response.statusText)
      data = await response.json()
    } catch {
      for (const { row } of batch) progress(row, true)
      continue
    }
    batch.forEach((entry, index) => {
      if (!entry.row.isConnected) return
      entry.found = data[index].username !== undefined
      formatDossier(entry.row, data[index], entry.email)
    })
    pruneMisses()
  }
}

function processInput(input) {
  const emails = extract_emails(input)
  // Update global seemail for backward compatibility
  seemail = emails[0] || ''
  statusText.textContent = emails.length > 1 ? `${emails.length} emails: ${emails.join(', ')}`
    : seemail || noEmail

  // Process each new email
  const entries = []
  const fragment = document.createDocumentFragment()
  for (const email of emails) {
    const key = email.toLowerCase()
    if (seen.has(key)) continue
    const row = document.getElementById('result').content.firstElementChild.cloneNode(true)
    // would it be safer/clearer to find this by id?
    const entry = { key, email, row }
    row.querySelector('.email').textContent = email
    progress(row, false)
    row.querySelector('.retry').onclick = () => {
      progress(row, false)
      getDossiers([entry])
    }

    // Add close button (Codebuff's code here)
    // Add close button to error message
    row.querySelector('.close-btn').onclick = () => {
      dismiss(entry)
      updateCount()
    }
    seen.set(key, entry)
    entries.push(entry)
    fragment.append(row)
  }
  previous = trackExtensions(previous, emails.map(email => seen.get(email.toLowerCase())))
  results.prepend(fragment)
  pruneMisses()
  getDossiers(entries)
}

//Setup listeners
clipboard.oninput = event => {
  clearTimeout(inputTimer)
  // clearText.disabled = !clipboard.value
  if (event.inputType === 'insertFromPaste') processInput(clipboard.value)
  else inputTimer = setTimeout(() => processInput(clipboard.value), 400)
}
/*
clearText.onclick = () => {
  clearInput()
  clipboard.focus()
}
clearAll.onclick = () => {
  reset()
  clipboard.focus()
}
*/
/* The token form intercepted submission. OAuth uses native form navigation.
    e.preventDefault() // do we need this?
*/
account.onsubmit = () => showSignIn()

document.addEventListener('click', event => {
  if (!tips.contains(event.target)) tips.open = false
})
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && tips.open) {
    tips.open = false
    tips.querySelector('summary').focus()
  }
})

/* Electron now loads the same origin as the web app. The old bridge used
  serverURL = null; //Signals that it hasn't been set yet (contrast to "" where it has)
  //Get port and set the server URL
  getPortMessage()
*/
function monitorClipboard() {
  let last
  clipboardTimer = setInterval(async () => {
    const text = await window.desktop.readClipboard()
    if (clipboard.disabled || text === last) return
    last = clipboard.value = text
    // clearText.disabled = !text
    processInput(text)
  }, 1000)
}

// This is what runs when the page loads
async function start() {
  const reason = location.hash.slice(1)
  if (reason) history.replaceState(null, '', location.pathname)
  let username
  try {
    const response = await fetch('/session')
    if (!response.ok) throw new Error(response.statusText)
    username = (await response.json()).username
  } catch {
    return showSignIn(loginMessages.offline)
  }
  if (!username) return showSignIn(Object.hasOwn(loginMessages, reason) ? loginMessages[reason] : '')
  document.getElementById('username').textContent = username
  signin.hidden = true
  account.hidden = false
  clipboard.disabled = false
  if (matchMedia('(pointer: fine)').matches) clipboard.focus()
  if (window.desktop) monitorClipboard() // start monitoring when got auth token
}

window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload()
})
start()

// ---------------------------------- 80chars --------------------------------->
