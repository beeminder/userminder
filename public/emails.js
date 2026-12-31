// Beeminder accepts a list of users in a GET request. Keep each URL short.
const batchSize = 10

const erx = // eg a@b.c or a+b@c-d.e or even +-@x.co or _@.a or +@-b
    // /[\w\-\.\_\+]+\@[\w\-\.\_]+[a-zA-Z]/
    /[\w.+-]+@[\w.-]+\.[a-z]+/i
const address = new RegExp('^' + erx.source + '$', 'i')
const inText = new RegExp('(?<![\\w.+-])' + erx.source + '(?![\\w-])', 'gi')

function isEmail(text) {
  return typeof text === 'string' && text.length <= 254 && address.test(text)
}

// Take a string and return all email addresses found in it
function extract_emails(s) {
  const unique = new Map()
  for (const email of s.match(inText) || []) {
    const key = email.toLowerCase()
    if (isEmail(email) && !unique.has(key)) unique.set(key, email)
  }
  return [...unique.values()]
}

// Legacy function for backward compatibility
function extract_email(s) {
  const emails = extract_emails(s)
  return emails.length > 0 ? emails[0] : ''
}

// Only link replacements. Two addresses present in the same paste are independent.
function trackExtensions(previous, current) {
  const present = new Set(current)
  const added = current.filter(entry => !previous.has(entry))
  for (const entry of added) entry.extension = undefined
  for (const entry of previous) {
    if (!present.has(entry)) {
      entry.extension = added.find(next => next.key.startsWith(entry.key))
    }
  }
  return present
}

// A pending or failed lookup has no verdict. Replies can arrive in either order.
function subsumed(entry) {
  if (entry.found !== false) return false
  for (let next = entry.extension; next; next = next.extension) {
    if (next.found) return true
  }
  return false
}

if (typeof module !== 'undefined') {
  module.exports = { isEmail, batchSize, extract_email, extract_emails, trackExtensions, subsumed }
}
