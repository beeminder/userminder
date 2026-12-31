const qual = require('node:test')
const assert = require('node:assert/strict')
const { extract_email, extract_emails, trackExtensions, subsumed } = require('../public/emails')

qual('legacy single-address lookups return the first address or an empty string', () => {
  assert.equal(extract_email('Sender <abc+one@domain.tld>, cc xyz@domain.tld'), 'abc+one@domain.tld')
  assert.equal(extract_email('no address'), '')
})

qual('pasted addresses keep their original order, first spelling, plus tags and subdomains', () => {
  const text = 'From: <Sam+tag@one.example.org> (cc: z@a-b.net). SAM+TAG@one.example.org'
  assert.deepEqual([...extract_emails(text)], ['Sam+tag@one.example.org', 'z@a-b.net'])
})

const lookup = (key, found) => ({ key, found })

qual('each completed lookup replaces the preceding miss as an address grows', () => {
  const first = lookup('alice@gmail.c', false)
  const second = lookup('alice@gmail.co')
  const full = lookup('alice@gmail.com')
  const previous = trackExtensions(new Set([first]), [second])
  assert.equal(subsumed(first), false)
  second.found = false
  assert.equal(subsumed(first), true)
  assert.equal(subsumed(second), false)
  trackExtensions(previous, [full])
  assert.equal(subsumed(second), false)
  full.found = true
  assert.equal(subsumed(second), true)
  assert.equal(subsumed(full), false)
})

qual('a longer miss replaces earlier misses even when the middle reply arrives last', () => {
  const first = lookup('alice@gmail.c', false)
  const second = lookup('alice@gmail.co')
  const full = lookup('alice@gmail.com')
  const previous = trackExtensions(new Set([first]), [second])
  trackExtensions(previous, [full])
  full.found = false
  assert.equal(subsumed(first), true)
  assert.equal(subsumed(second), false)
  second.found = false
  assert.equal(subsumed(second), true)
  assert.equal(subsumed(full), false)
})

qual('a late miss is subsumed even across several pauses in typing', () => {
  const first = lookup('sam@example.c')
  const second = lookup('sam@example.co', false)
  const full = lookup('sam@example.com')
  const previous = trackExtensions(new Set([first]), [second])
  trackExtensions(previous, [full])
  full.found = true
  assert.equal(subsumed(first), false)
  assert.equal(subsumed(second), true)
  first.found = false
  assert.equal(subsumed(first), true)
})

qual('a shorter registered address and unrelated misses survive a successful extension', () => {
  const short = lookup('sam@example.co', true)
  const other = lookup('sue@example.co', false)
  const full = lookup('sam@example.com', true)
  trackExtensions(new Set([short, other]), [full])
  assert.equal(subsumed(short), false)
  assert.equal(subsumed(other), false)
})

qual('two addresses explicitly present together stay separate, even with a shared prefix', () => {
  const short = lookup('sam@example.co', false)
  const full = lookup('sam@example.com', true)
  trackExtensions(new Set([short]), [short, full])
  assert.equal(subsumed(short), false)
})

qual('returning to the shorter address before a reply preserves its result', () => {
  const short = lookup('sam@example.co', false)
  const full = lookup('sam@example.com')
  const previous = trackExtensions(new Set([short]), [full])
  trackExtensions(previous, [short])
  full.found = true
  assert.equal(subsumed(short), false)
})
