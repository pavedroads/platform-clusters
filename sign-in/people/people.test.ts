import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { Keycloak } from './keycloak.ts'
import { APPROVAL, FORGOTTEN, OutList, readList, strayLines } from './list.ts'
import { headOf, onCall, onlyANumber, type Said, tooMany, untar, whatOrgSays } from './org.ts'
import { People } from './people.ts'
import { codeAt, standIn } from './stand-in.ts'
import { bringInStep } from './step.ts'

/** A folder of its own. It is gone when the tests end. */
const made: string[] = [], fresh = (name: string) => { made.push(mkdtempSync(join(tmpdir(), name))); return made.at(-1)! }
after(() => { for (const folder of made) rmSync(folder, { recursive: true, force: true }) })

// JSON is YAML too, so these tests need no package.
const read = (text: string) => JSON.parse(text)
const team = (name: string, members: object, more = {}) => [`teams/${name}.yaml`, JSON.stringify({ name, members, invented: true, ...more })] as const
const org = (accounts: object, ...teams: (readonly [string, string])[]) => new Map<string, string>([['accounts.yaml', JSON.stringify(accounts)], ...teams])
const checkout = team('checkout', { 'sofia-marques': 'approver', 'yuki-tanaka': 'approver', 'leila-haddad': { role: 'engineer', playedBy: 'A-Real-Account' }, 'owen-price': 'engineer', 'ben-whitfield': 'product' })
const security = team('security', { 'amara-mensah': 'security', 'daniel-cho': 'security' })

test('the codes are those of RFC 6238', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
  assert.equal(codeAt(secret, 59), '287082')
  assert.equal(codeAt(secret, 1111111109), '081804')
  assert.equal(codeAt(secret, 2000000000), '279037')
  assert.match(standIn('seed', 'leila-haddad').secret, /^[A-Z2-7]{32}$/)
  assert.notEqual(standIn('seed', 'leila-haddad').password, standIn('seed', 'owen-price').password)
})

test('the answer of Git and a packed folder', () => {
  const sha = 'a'.repeat(40)
  assert.equal(headOf(`001e# service=git-upload-pack\n00000153${sha} HEAD\0multi_ack\n003d${sha} refs/heads/main\n0000`), sha)
  assert.throws(() => headOf('nothing'))
  const folder = fresh('org-')
  mkdirSync(join(folder, 'company-org-abc/teams'), { recursive: true })
  writeFileSync(join(folder, 'company-org-abc/teams/checkout.yaml'), 'name: checkout\n# é\n')
  writeFileSync(join(folder, 'company-org-abc/empty.yaml'), '')
  const packed = execFileSync('tar', ['-czf', '-', '--format=pax', '-C', folder, 'company-org-abc'], { maxBuffer: 1e7 })
  const files = untar(packed)
  assert.equal(files.get('teams/checkout.yaml'), 'name: checkout\n# é\n')
  assert.equal(files.get('empty.yaml'), '')
})

test('Leila is an engineer in checkout, and a real account plays them', () => {
  const said = whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read)
  assert.deepEqual(said.people.get('leila-haddad')!.groups, ['checkout', 'checkout-engineer', 'everyone', 'me-leila-haddad'])
  const real = said.people.get('a-real-account')!
  assert.equal(real.number, '4711')
  assert.deepEqual(real.groups, ['checkout', 'checkout-engineer', 'everyone', 'me-a-real-account'])
  assert.deepEqual(real.plays, ['checkout/leila-haddad'])
  assert.equal(said.people.size, 8)
})

test('a real account without a number does not get in', () => {
  const said = whatOrgSays(org({}, checkout), read)
  assert.equal(said.people.has('a-real-account'), false)
  assert.match(said.problems.join(), /no number/)
})

test('nobody gets in with playedBy in a real team, a strange role or the number of somebody else', () => {
  const real = team('real', { 'b-real-account': { role: 'engineer', playedBy: 'a-real-account' }, 'c-real-account': 'admin' }, { invented: false })
  const said = whatOrgSays(org({ 'a-real-account': 1, 'b-real-account': 2, 'c-real-account': 3 }, real), read)
  const groups = (name: string) => said.people.get(name)!.groups
  assert.deepEqual([...said.people.keys()].map(groups), [['everyone', 'me-b-real-account', 'real', 'real-engineer'], ['everyone', 'me-a-real-account'], ['everyone', 'me-c-real-account']], 'a number alone opens no team')
  assert.throws(() => whatOrgSays(org({ x1: 5, x2: 5 }, real), read), /one number/)
  assert.throws(() => whatOrgSays(new Map([checkout]), read), /accounts.yaml/)
})

test('Owen joins Checkout: a number without a team comes in, to ask for one', () => {
  const said = whatOrgSays(org({ 'a-real-account': 4711, 'a-second-account': { number: 87654321, person: 'A-Real-Account' } }, team('checkout', { 'owen-price': 'engineer' })), read)
  assert.deepEqual(said.people.get('a-real-account'), { name: 'a-real-account', invented: false, number: '4711', plays: [], groups: ['everyone', 'me-a-real-account'], away: false })
  assert.equal(said.people.get('a-second-account')!.first, '4711', 'two accounts, one person')
  assert.deepEqual([...said.people.values()].filter(onlyANumber).map(p => p.name), ['a-real-account', 'a-second-account'])
})

test('an owner is a real person of Platform and Security while these teams are invented', () => {
  const strong = ['strong-accounts.yaml', JSON.stringify({ github: { platform: 'a-real-account', security: 'no second person' }, 'clusters-machine': { platform: 'b-real-account', security: 'c-real-account' } })] as const
  const teams = (invented: boolean) => [team('platform', { 'chloe-dubois': 'platform' }, { invented }), team('security', { 'amara-mensah': 'security', 'daniel-cho': 'security' })]
  const accounts = { 'a-real-account': 1, 'b-real-account': 2, 'chloe-dubois': 3 }
  const said = whatOrgSays(org(accounts, ...teams(true), strong), read)
  assert.deepEqual(said.people.get('a-real-account')!.groups, ['everyone', 'me-a-real-account', 'platform', 'platform-platform', 'security', 'security-security'])
  assert.deepEqual(said.people.get('b-real-account')!.groups, ['everyone', 'me-b-real-account'], 'another strong door makes nobody one of Security')
  assert.deepEqual(said.problems.filter(p => p.startsWith('strong')), ['strong-accounts.yaml: c-real-account has the door clusters-machine, but no number in accounts.yaml'])
  assert.deepEqual(whatOrgSays(org(accounts, ...teams(false), strong), read).people.get('a-real-account')!.groups, ['everyone', 'me-a-real-account', 'security', 'security-security'], 'Platform has real people now')
})

test('A guest has a last day: reads until then, belongs to no team, and 45 days are too long', () => {
  const at = (day: string, until: unknown, more = {}) => whatOrgSays(org({ 'an-auditor': 4712, ...more }, checkout, ['guests.yaml', JSON.stringify({ 'An-Auditor': { reason: 'yearly audit', until } })]), read, new Date(`${day}T12:00:00Z`))
  const guest = at('2026-12-25', '2027-01-20').people.get('an-auditor')!
  assert.deepEqual([guest.groups, guest.guest], [['guests', 'me-an-auditor'], '2027-01-20'])
  assert.ok(at('2027-01-20', '2027-01-20').people.has('an-auditor'), 'the last day counts')
  assert.equal(at('2027-01-21', '2027-01-20').people.has('an-auditor'), false)
  for (const wrong of ['2027-02-08', undefined, 'soon']) assert.match(at('2026-12-25', wrong).problems.join(), /an-auditor needs a last day, at most 30 days away/)
  assert.equal(at('2026-12-25', '2027-02-08').people.has('an-auditor'), false)
  assert.match(at('2026-12-25', '2027-01-20', { 'an-auditor': undefined }).problems.join(), /an-auditor has no number/)
})

test('away closes the door until the day', () => {
  const t = team('merchants', { 'ines-carvalho': { role: 'approver', away: '2027-09-01' } })
  assert.equal(whatOrgSays(org({}, t), read, new Date('2027-08-31T12:00:00Z')).people.get('ines-carvalho')!.away, true)
  assert.equal(whatOrgSays(org({}, t), read, new Date('2027-09-01T00:00:00Z')).people.get('ines-carvalho')!.away, false)
})

test('a list with a mistake is named, so that somebody can mend it', () => {
  for (const name of ['rota.yaml', 'guests.yaml', 'strong-accounts.yaml', 'accounts.yaml'])
    assert.throws(() => whatOrgSays(org({ 'a-real-account': 4711 }, checkout, [name, '2026-12-21: {first: yuki-tanaka']), read), new RegExp(`^Error: ${name} in company-org can't be read, so nobody's account changes until it can: `), name)
})

test('the rota', () => {
  const rota = JSON.stringify({ '2026-12-21': { first: 'Yuki-Tanaka', second: 'leila-haddad' }, '2026-12-28': 'leila-haddad' })
  assert.equal(onCall(rota, read, new Date('2026-12-25T00:00:00Z')), 'yuki-tanaka')
  assert.equal(onCall(rota, read, new Date('2027-01-05T00:00:00Z')), 'leila-haddad')
  assert.equal(onCall(undefined, read, new Date()), undefined)
})

test('three at once, half of a team or an empty list is held', () => {
  const g = (t: string) => ['everyone', t, `${t}-engineer`]
  const five = new Map(['a', 'b', 'c', 'd', 'e'].map(n => [n, g('checkout')]))
  const without = (...names: string[]) => new Map([...five].filter(([n]) => !names.includes(n)))
  assert.deepEqual(tooMany(five, without('a')), [])
  assert.deepEqual(tooMany(five, without('a', 'b')), [])
  assert.deepEqual(tooMany(five, without('a', 'b', 'c')), ['a', 'b', 'c'])
  assert.deepEqual(tooMany(new Map([['a', g('two')], ['b', g('two')]]), new Map()), ['a', 'b'])
  assert.deepEqual(tooMany(new Map([['a', g('platform')]]), new Map([['a', g('platform')]])), [])
  const alone = new Map(['a', 'b', 'c'].map(n => [n, ['everyone', `me-${n}`]]))
  assert.deepEqual(tooMany(alone, new Map([['a', alone.get('a')!]])), ['b', 'c'], 'also those without a team')
  assert.deepEqual(tooMany(alone, new Map(['a', 'b', 'c'].map(n => [n, g('checkout')]))), [], 'whoever gets a team does not go')
})

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1')
  await new Promise(done => server.once('listening', done))
  const { port } = server.address() as any
  await new Promise(done => server.close(done))
  return port
}

// A small stand-in for Keycloak: just what keycloak.ts asks for. And one for the list `people-out` in Kubernetes.
async function fake(t: any) {
  const users = new Map<string, any>(), groups = new Map<string, string>(), log: string[] = [], away = { now: false, for: '' }
  const list = { lines: { [APPROVAL]: 'out: {}' } as Record<string, string | null>, version: 1, away: false, read: () => {} }
  let n = 0
  const server = createServer(async (q, a) => {
    let body = ''
    for await (const part of q) body += part
    const url = new URL(q.url!, 'http://x'), end = (code: number, said?: unknown) => a.writeHead(code).end(said === undefined ? '' : JSON.stringify(said))
    if (url.pathname === '/the-list') {
      assert.deepEqual([q.headers.authorization, q.headers['content-type']], ['Bearer the pod pass', 'application/merge-patch+json'])
      if (list.away) return end(500)
      if (q.method === 'GET') list.read(); else {
        const { data, metadata } = JSON.parse(body)
        if (metadata && metadata.resourceVersion !== String(list.version)) return end(409)
        for (const [who, word] of Object.entries<string | null>(data)) if (word === null) delete list.lines[who]; else list.lines[who] = word
        list.version++
      }
      return end(200, { metadata: { resourceVersion: String(list.version) }, data: list.lines })
    }
    if (away.now || (away.for && url.pathname.endsWith(away.for))) return end(503)
    if (url.pathname.endsWith('/token')) {
      assert.equal(new URLSearchParams(body).get('client_assertion'), 'the pod pass')
      return end(200, { access_token: 'x', expires_in: 600 })
    }
    const path = url.pathname.replace('/admin/realms/pavedroads', ''), said = body ? JSON.parse(body) : undefined
    if (q.method !== 'GET') log.push(`${q.method} ${path.replace(/u\d+/, id => users.get(id)?.username ?? id)}`)
    if (path === '/groups') {
      if (q.method === 'POST') { groups.set(said.name, `g${++n}`); return end(201) }
      return end(200, [...groups].map(([name, id]) => ({ name, id })))
    }
    if (path === '/users') {
      if (q.method === 'GET') return end(200, [...users.values()].slice(Number(url.searchParams.get('first')), Number(url.searchParams.get('first')) + 100))
      const id = `u${++n}`
      for (const g of said.groups) assert.ok(groups.has(g.slice(1)), g)
      users.set(id, { ...said, id, sessions: ['a tab'], groups: said.groups.map((g: string) => g.slice(1)), credentials: said.credentials.map((c: any, i: number) => ({ ...c, id: `c${i}` })) })
      return end(201)
    }
    if (path === '/events') return end(200, [{ error: 'access_denied', details: { identity_provider: 'github', identity_provider_identity: '815' } }, { error: 'user_disabled', details: { identity_provider: 'github', identity_provider_identity: '816' } }])
    const [, , id, what, which] = path.split('/'), u = users.get(id)
    if (!u) return end(404)
    if (!what && q.method === 'DELETE') { users.delete(id); return end(204) }
    if (!what) { Object.assign(u, said); return end(204) }
    if (what === 'groups' && q.method === 'GET') return end(200, u.groups.map((name: string) => ({ name, id: groups.get(name) })))
    if (what === 'groups') {
      const name = [...groups].find(([, g]) => g === which)![0]
      u.groups = q.method === 'PUT' ? [...u.groups, name] : u.groups.filter((g: string) => g !== name)
      return end(204)
    }
    if (what === 'federated-identity' && q.method === 'GET') return end(200, u.federatedIdentities)
    if (what === 'federated-identity') { u.federatedIdentities = q.method === 'POST' ? [said] : []; return end(204) }
    if (what === 'credentials' && q.method === 'GET') return end(200, u.credentials)
    if (what === 'credentials') { u.credentials = u.credentials.filter((c: any) => c.id !== which); return end(204) }
    if (what === 'sessions') return end(200, u.sessions ?? [])
    if (what === 'logout') { u.sessions = []; return end(204) }
    end(500)
  }).listen(0, '127.0.0.1')
  await new Promise(done => server.once('listening', done))
  const file = join(fresh('pass-'), 'pass'), at = `http://127.0.0.1:${(server.address() as any).port}`, realm = `${at}/realms/pavedroads`
  writeFileSync(file, 'the pod pass\n')
  const keycloak = new Keycloak(realm, file, 'seed')
  const user = (name: string) => [...users.values()].find(u => u.username === name)
  t.after(() => { server.close(); server.closeAllConnections() })
  return { keycloak, users, user, log, list, away, realm, file, address: `${at}/the-list` }
}

const calls = generateKeyPairSync('ed25519'), KEYS = { keys: [{ ...calls.publicKey.export({ format: 'jwk' }), kid: 'calls', alg: 'EdDSA' }] }
const b = (data: any) => Buffer.from(JSON.stringify(data)).toString('base64url')
/** A paper of the approval service: the whole list of those who are out. It has sent every list with a smaller number. */
const paper = (more: any = {}, typ = 'people-out+jwt') => { const now = Math.floor(Date.now() / 1000), after = Array.from({ length: Number(more.serial ?? 1) || 0 }, (_, n) => n), p = `${b({ alg: 'EdDSA', kid: 'calls', typ })}.${b({ iss: 'approval', aud: 'people', iat: now, exp: now + 60, jti: randomUUID(), order: 'out', serial: 1, after, out: {}, asks: [], ...more })}`; return `${p}.${sign(null, Buffer.from(p), calls.privateKey).toString('base64url')}` }

/** The whole program but for its door, on these stand-ins. `f.org` is what company-org says now. */
async function program(t: any, first: Said) {
  const f = await fake(t), said: string[] = [], now = { org: first as Said | Error, agreed: '', slow: Promise.resolve() }
  let n = 0, had: unknown
  const read = async () => { if (now.org instanceof Error) throw now.org; return now.org }
  const begin = (keycloak = f.keycloak) => new People({ keycloak, list: new OutList(f.address, f.file), org: { head: async () => { await read(); if (had !== now.org) n++; had = now.org; return String(n) }, said: async () => { const files = await read(); await now.slow; return files } }, agreed: () => now.agreed, signers: () => KEYS, say: (_, text) => { said.push(text) } })
  const who = (...names: string[]) => names.map(name => `${name} ${f.user(name)?.enabled ? 'in' : 'out'}`).join(', ')
  let serial = 0
  const it = {
    ...f, now, said, begin, people: begin(), who,
    /** The approval service sends a new list. */
    list: f.list, tell: (out: string[] | Record<string, string>, ...asks: string[]) => it.people.take(paper({ serial: ++serial, out: Array.isArray(out) ? Object.fromEntries(out.map(one => [one, 'T by amara-mensah'])) : out, asks })),
  }
  await it.people.look()
  return it
}
const nobody = async () => undefined

test('a line opens the door, and without it the door is shut', async t => {
  const f = await fake(t)
  const first = whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read)
  assert.equal((await bringInStep(first, f.keycloak, '', nobody)).done.length, 8)
  assert.deepEqual(f.user('a-real-account').federatedIdentities[0].userId, '4711')
  assert.equal(f.user('leila-haddad').credentials.length, 2)
  f.log.length = 0
  assert.deepEqual((await bringInStep(first, f.keycloak, '', nobody)).done, [])
  assert.deepEqual([...f.log], [], 'the second time nothing changes')

  f.user('a-real-account').credentials.push({ id: 'k1', type: 'webauthn' })
  const played = team('checkout', { ...JSON.parse(checkout[1]).members, 'leila-haddad': 'engineer' })
  assert.deepEqual((await bringInStep(whatOrgSays(org({ 'a-real-account': 4711 }, played, security), read), f.keycloak, '', nobody)).done, ['a-real-account is put right'])
  assert.deepEqual(f.user('a-real-account').groups, ['everyone', 'me-a-real-account'], 'the number is still there, the team is not')
  assert.deepEqual((await bringInStep(whatOrgSays(org({ 'b-real-account': 4712 }, played, security), read), f.keycloak, '', nobody)).done, ['a-real-account is out: no line any more', 'b-real-account is new'])
  const gone = f.user('a-real-account')
  assert.deepEqual([gone.enabled, gone.federatedIdentities, gone.groups, gone.credentials], [false, [], [], []])
  assert.ok(f.log.includes('POST /users/a-real-account/logout'))

  assert.deepEqual((await bringInStep(first, f.keycloak, '', nobody)).done, ['b-real-account is out: no line any more', 'a-real-account is put right'])
  assert.deepEqual([gone.enabled, gone.federatedIdentities[0].userId, gone.groups.length], [true, '4711', 4])
})

test('whoever is on the list of the approval service stays out, whatever their line says, until a list comes without them', async t => {
  const f = await program(t, whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read))
  f.user('a-real-account').credentials.push({ id: 'k1', type: 'webauthn' })
  assert.deepEqual(await f.tell(['owen-price', '4711']), [200, { serial: 1, is: { 4711: 'shut', 'owen-price': 'shut' } }])
  assert.equal(f.who('owen-price', 'a-real-account', 'yuki-tanaka'), 'owen-price out, a-real-account out, yuki-tanaka in')
  assert.deepEqual([f.user('a-real-account').credentials, f.log.filter(l => l.endsWith('/logout'))], [[], ['POST /users/a-real-account/logout', 'POST /users/owen-price/logout']], 'every session ends, and the second factor is gone')
  await f.people.look(); f.log.length = 0; await f.people.look()
  assert.deepEqual([f.who('owen-price', 'a-real-account'), f.log], ['owen-price out, a-real-account out', []])
  assert.deepEqual(await f.tell(['4711'], 'owen-price'), [200, { serial: 2, is: { 4711: 'shut', 'owen-price': 'open' } }])
  assert.equal(f.who('owen-price', 'a-real-account'), 'owen-price in, a-real-account out')
  await f.tell([]); await f.people.look()
  assert.equal(f.who('owen-price', 'a-real-account'), 'owen-price in, a-real-account in', 'also when nobody asks about them')
  assert.equal(f.user('a-real-account').federatedIdentities[0].userId, '4711')
})

test('there are more accounts than Keycloak gives at once', async t => {
  const f = await program(t, whatOrgSays(org(Object.fromEntries(Array.from({ length: 150 }, (_, n) => [`real-${n}`, 1000 + n])), checkout, security), read))
  assert.deepEqual([(await f.tell(['1149'], '1149'))[0], f.who('real-148', 'real-149')], [200, 'real-148 in, real-149 out'])
})

test('an older list never replaces a newer one, and the same one twice does nothing', async t => {
  const f = await program(t, whatOrgSays(org({}, checkout, security), read)), list = (serial: number, ...out: string[]) => paper({ serial, out: Object.fromEntries(out.map(who => [who, 'T by amara-mensah'])) }), newer = list(20, 'owen-price')
  assert.deepEqual(await Promise.all([f.people.take(newer), f.people.take(newer)]).then(all => all.map(([code]) => code)), [200, 200], 'Pave brings a paper again when it heard no answer')
  const { version } = f.list
  assert.deepEqual([(await f.people.take(newer))[0], f.list.version], [200, version], 'nothing is written twice')
  assert.deepEqual(await f.people.take(list(19)), [410, { error: 'this list, 19, is older than the one that counts, 20' }])
  assert.deepEqual([(await f.begin().take(list(19, 'yuki-tanaka')))[0], f.who('owen-price', 'yuki-tanaka')], [410, 'owen-price out, yuki-tanaka in'], 'also after the program began anew')
})

test('the approval service comes back from an older copy of its memory, or with none: whoever it has forgotten stays out', async t => {
  const f = await program(t, whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read)), T = 'T by amara-mensah', send = (serial: number, after: number[], ...out: string[]) => f.people.take(paper({ serial, after, out: Object.fromEntries(out.map(who => [who, T])), asks: out }))
  await send(10, [], '4711', 'ben-whitfield')
  // It sent 10, and then a copy of that day comes back. Meanwhile the sign-in has 20.
  f.list.lines['yuki-tanaka'] = 'by hand'; await send(20, [10], '4711', 'owen-price', 'yuki-tanaka'); f.said.length = 0
  assert.equal((await send(30, [10], '4711', 'sofia-marques'))[0], 200, 'its number comes from the clock, so its list counts at once')
  assert.equal(f.who('a-real-account', 'sofia-marques', 'owen-price', 'yuki-tanaka', 'ben-whitfield'), 'a-real-account out, sofia-marques out, owen-price out, yuki-tanaka out, ben-whitfield out')
  assert.deepEqual(Object.keys(f.list.lines), [APPROVAL, 'yuki-tanaka', 'owen-price']); assert.equal(f.list.lines['owen-price'], `${T}. ${FORGOTTEN}`); assert.equal(f.list.lines['yuki-tanaka'], 'by hand')
  assert.ok(f.said.includes(`owen-price stays out by a line by hand. ${FORGOTTEN}`), f.said.join('\n'))
  await f.people.look()
  assert.equal(f.who('ben-whitfield', 'owen-price'), 'ben-whitfield in, owen-price out', 'two people let Ben in again, and 20 said so already')
  assert.deepEqual(f.people.state.problems, [`people-out: owen-price stays out. ${T}. ${FORGOTTEN}. So put them out on its page once more, or let them in by hand`])
  // The next one follows the last. An empty memory has sent nothing before, and somebody can have written the first list by hand.
  await send(31, [30]); await f.people.look()
  assert.equal(f.who('a-real-account', 'sofia-marques', 'owen-price'), 'a-real-account in, sofia-marques in, owen-price out')
  // An empty memory hears "that was not me" about somebody whom Security had put out: this ends in a moment, and the older reason does not.
  await send(32, [31], '4711'); await f.people.take(paper({ serial: 33, after: [0], out: { 4711: 'U by a-real-account' }, asks: ['4711'] }))
  assert.equal((await send(34, [33]))[0], 200); await f.people.look(); assert.equal(f.who('a-real-account'), 'a-real-account out'); assert.equal(f.list.lines[4711], `${T}. ${FORGOTTEN}`); delete f.list.lines[4711]
  await send(35, [34], '4711'); await send(40, [0]); f.list.lines[APPROVAL] = `{"out": {"sofia-marques": "${T}"}}`; await send(41, [0, 40]); await f.people.look()
  assert.equal(f.who('a-real-account', 'sofia-marques'), 'a-real-account out, sofia-marques out')
})
test('the list here comes back from an older copy: the approval service knows that one, so whoever it has let in since then comes in', async t => {
  const f = await program(t, whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read)), T = 'T by amara-mensah', send = (serial: number, after: number[], ...out: string[]) => f.people.take(paper({ serial, after, out: Object.fromEntries(out.map(who => [who, T])) }))
  await send(10, [0], '4711'); const copy = { ...f.list.lines }
  await send(20, [10]); await send(30, [20]); f.list.lines = copy; f.list.version++; await send(40, [30]); await f.people.look()
  assert.deepEqual([Object.keys(f.list.lines), f.who('a-real-account')], [[APPROVAL], 'a-real-account in'])
})

test('a second account of somebody who is out stays out by the word in company-org, also before the approval service has read it', async t => {
  const says = (second: unknown) => whatOrgSays(org({ 'a-real-account': 4711, 'a-second-account': second }, checkout, security), read), f = await program(t, says(4712)), theirs = { number: 4712, person: 'A-Real-Account' }
  await f.tell(['4711'])
  assert.equal(f.who('a-real-account', 'a-second-account'), 'a-real-account out, a-second-account in')
  f.user('a-second-account').credentials.push({ id: 'k1', type: 'webauthn' }); f.now.org = says(theirs); await f.people.look()
  assert.deepEqual([f.who('a-second-account'), f.user('a-second-account').credentials], ['a-second-account out', []])
  assert.ok(f.said.includes('a-second-account is out: they are on the list of those who are out: T by amara-mensah'), f.said.join('\n'))
  f.now.org = says(4712); await f.people.look()
  assert.equal(f.who('a-second-account'), 'a-second-account in', 'the word was a mistake, and it is gone')
  f.now.org = whatOrgSays(org({ 'a-real-account': 4711, 'one-more': { number: 4713, person: 'a-real-account' } }, checkout, security), read); await f.people.look()
  assert.equal(f.who('one-more'), 'one-more out', 'a new one does not come in for half a minute either')
})

test('somebody is put out while nobody knows the number: the name keeps the real account out, and an invented person of this name does not', async t => {
  const says = (accounts: object) => whatOrgSays(org(accounts, checkout, security), read), f = await program(t, says({ 'a-reader': 14 }))
  assert.deepEqual(await f.tell(['github.a-real-account', 'github.a-reader', 'robin'], 'github.a-reader', 'github.a-real-account'), [200, { serial: 1, is: { 'github.a-real-account': 'shut', 'github.a-reader': 'shut', robin: 'shut' } }])
  assert.equal(f.who('a-reader'), 'a-reader out')
  f.now.org = says({ 'a-reader': 14, 'a-real-account': 4711, robin: 15 }); await f.people.look()
  assert.equal(f.who('a-reader', 'a-real-account', 'robin'), 'a-reader out, a-real-account out, robin in', '"robin" was an invented person, and the account is somebody else')
  await f.tell(['github.owen-price', '4711']); await f.people.look()
  assert.equal(f.who('owen-price', 'a-real-account', 'a-reader'), 'owen-price in, a-real-account out, a-reader in')
})

test('a name that belongs to the programs of Keycloak opens nothing, and an account with such a name can be shut', async t => {
  const f = await program(t, whatOrgSays(org({ 'service-account-x': 14, 'a-real-account': 4711 }, checkout, security), read))
  assert.deepEqual([f.who('service-account-x', 'a-real-account'), f.people.state.problems], ['service-account-x out, a-real-account in', ["service-account-x can't sign in: in Keycloak only programs have names like this"]])
  // The older program let one in. A program has neither a link nor a password of ours.
  const user = (n: number, more: object) => f.users.set(`u9${n}`, { id: `u9${n}`, username: `service-account-${n}`, enabled: true, groups: [], federatedIdentities: [], credentials: [], sessions: [], ...more })
  user(1, { federatedIdentities: [{ identityProvider: 'github', userId: '15' }] }); user(2, { attributes: { mark: ['x'] } }); user(3, {})
  assert.deepEqual([(await f.tell(['15'], '15'))[0], f.who('service-account-1')], [200, 'service-account-1 out'])
  await f.begin().look()
  assert.equal(f.who('service-account-1', 'service-account-2', 'service-account-3'), 'service-account-1 out, service-account-2 out, service-account-3 in')
})

test('nobody waits for a slow GitHub: whoever has to go goes, and what was read earlier changes nothing any more', async t => {
  const says = (accounts: object) => whatOrgSays(org(accounts, checkout, security), read), f = await program(t, says({ 'a-real-account': 4711 }))
  let go = () => {}; f.now.slow = new Promise(done => { go = done })
  f.now.org = says({ 'a-real-account': 4711, 'b-real-account': 4712 }); const look = f.people.look()
  assert.deepEqual([await f.tell(['4711'], '4711'), f.who('a-real-account')], [[200, { serial: 1, is: { 4711: 'shut' } }], 'a-real-account out'], 'in the middle of a look')
  const slow = f.now.slow; f.now.slow = Promise.resolve(); f.now.org = says({ 'a-real-account': 4711 }); await f.people.look(); f.said.length = 0
  go(); await slow; await look
  assert.deepEqual([f.user('b-real-account'), f.said], [undefined, []], 'the look before has the older files')
  // The answer about whoever may come in again does not wait for ever either, and nor does the next list.
  f.now.slow = new Promise(done => { go = done }); const began = Date.now()
  assert.deepEqual(await f.tell([], '4711'), [404, { error: '4711 is not in yet: company-org is still being read', serial: 2, is: { 4711: '4711 is not in yet: company-org is still being read' } }])
  assert.deepEqual([(await f.tell(['owen-price'], 'owen-price'))[0], f.who('owen-price')], [200, 'owen-price out']); assert.ok(Date.now() - began < 5_000)
  go()
})

test('the number says who is out. A new name is no way back in, and whoever gets the old name is not touched', async t => {
  const says = (accounts: object, plays: string) => whatOrgSays(org(accounts, team('checkout', { ...JSON.parse(checkout[1]).members, 'leila-haddad': { role: 'engineer', playedBy: plays } }), security), read)
  const f = await program(t, says({ 'a-real-account': 4711 }, 'a-real-account'))
  await f.tell(['4711'])
  f.now.org = says({ 'a-new-name': 4711 }, 'a-new-name'); await f.people.look()
  assert.equal(f.who('a-real-account', 'a-new-name'), 'a-real-account out, a-new-name out')
  assert.ok(f.said.includes('a-new-name is new, and not in: they are on the list of those who are out: T by amara-mensah'), f.said.join('\n'))
  f.now.org = says({ 'a-new-name': 4711, 'a-real-account': 77 }, 'a-new-name'); await f.people.look()
  assert.equal(f.who('a-real-account', 'a-new-name'), 'a-real-account in, a-new-name out')
  assert.equal(f.user('a-real-account').federatedIdentities[0].userId, '77')
  f.now.org = says({ 'a-new-name': 77, 'a-real-account': 4711 }, 'a-new-name'); await f.people.look()
  assert.equal(f.who('a-real-account', 'a-new-name'), 'a-real-account out, a-new-name in', 'two names that change places')
  f.now.org = says({ 'a-newer-name': 4711 }, 'a-newer-name'); await f.people.look()
  assert.equal(f.who('a-real-account', 'a-new-name', 'a-newer-name'), 'a-real-account out, a-new-name out, a-newer-name out')
  assert.equal((await f.tell([], '4711'))[0], 200)
  assert.equal(f.who('a-real-account', 'a-new-name', 'a-newer-name'), 'a-real-account out, a-new-name out, a-newer-name in')
})

test('a list that comes before our files are read counts for the account that has the number then', async t => {
  const f = await program(t, whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read))
  assert.equal((await f.tell(['77', '88']))[0], 200)
  assert.equal(f.who('a-real-account'), 'a-real-account in', '77 has this name in our files already, and it is still the account of 4711 here')
  f.now.org = whatOrgSays(org({ 'a-real-account': 77, 'the-first-one': 4711, 'somebody-new': 88 }, checkout, security), read); await f.people.look()
  assert.equal(f.who('a-real-account', 'the-first-one', 'somebody-new'), 'a-real-account out, the-first-one in, somebody-new out')
})

test('an invented person goes by the name, and nobody inherits it', async t => {
  const f = await program(t, whatOrgSays(org({ 'robin-smith': 14 }, checkout, security), read))
  await f.tell(['14', 'owen-price'])
  f.now.org = whatOrgSays(org({}, team('checkout', { ...JSON.parse(checkout[1]).members, 'robin-smith': 'engineer' }), security, team('merchants', { 'ines-carvalho': 'approver' })), read)
  f.now.org.accounts = 1; await f.people.look()
  assert.equal(f.who('robin-smith', 'owen-price'), 'robin-smith in, owen-price out', 'the invented one has no number, and nobody put them out')
  f.now.org = whatOrgSays(org({ 'a-new-name': 14, 'owen-price': 4712 }, team('checkout', { 'sofia-marques': 'approver', 'yuki-tanaka': 'approver', 'leila-haddad': 'engineer', 'ben-whitfield': 'product' }), security), read); await f.people.look()
  assert.equal(f.who('a-new-name', 'owen-price'), 'a-new-name out, owen-price in')
  assert.deepEqual(f.user('owen-price').credentials, [], 'and no password of a stand-in opens a real account')
})

test('an invented person who is out stays out when all stand-ins get new passwords', async t => {
  const f = await program(t, whatOrgSays(org({}, checkout, security), read))
  await f.tell(['owen-price'])
  await f.begin(new Keycloak(f.realm, f.file, 'another seed')).look()
  assert.deepEqual([f.who('owen-price', 'yuki-tanaka'), f.user('owen-price').credentials[0].value], ['owen-price out, yuki-tanaka in', standIn('another seed', 'owen-price').password])
})

test('a guest whose time is over does not become one of us, and the list has nothing to do with that', async t => {
  const line = ['guests.yaml', JSON.stringify({ 'an-auditor': { reason: 'yearly audit', until: '2027-01-20' } })] as const
  const at = (day: string, accounts: object, ...more: (readonly [string, string])[]) => whatOrgSays(org(accounts, checkout, security, ...more), read, new Date(`${day}T12:00:00Z`)), f = await program(t, at('2026-12-25', { 'an-auditor': 4712 }, line))
  const step = async (day: string, accounts: object, ...more: (readonly [string, string])[]) => { f.said.length = 0; f.now.org = at(day, accounts, ...more); await f.people.look(); return f.said.filter(l => /^(an-auditor|a-new-name)/.test(l)) }, auditor = { 'an-auditor': 4712 }
  assert.deepEqual([f.who('an-auditor'), f.user('an-auditor').groups], ['an-auditor in', ['guests', 'me-an-auditor']])
  assert.deepEqual(await step('2026-12-26', auditor), ['an-auditor is out: their time as a guest is over'], 'somebody took the line away and forgot the number')
  await step('2026-12-27', auditor); await step('2026-12-28', auditor)
  assert.equal(f.who('an-auditor'), 'an-auditor out', 'and it stays so')
  assert.deepEqual(await step('2026-12-28', { 'a-new-name': 4712, 'an-auditor': 77 }), ['a-new-name is new, and not in: their time as a guest is over', 'an-auditor is put right'])
  assert.equal(f.who('an-auditor', 'a-new-name'), 'an-auditor in, a-new-name out', 'it goes by the number too, and whoever gets the name was no guest')
  await step('2026-12-29', auditor, line)
  assert.deepEqual([f.who('an-auditor'), f.user('an-auditor').groups.toSorted()], ['an-auditor in', ['guests', 'me-an-auditor']], 'a new line as a guest counts')
  // Security puts them out, and their visit ends meanwhile. Each of the two keeps them out by itself.
  await f.tell(['4712']); await step('2026-12-30', auditor, line)
  assert.deepEqual(await step('2027-01-21', auditor, line), ['an-auditor is out: their time as a guest is over'])
  await step('2027-01-22', auditor, ['guests.yaml', JSON.stringify({ 'an-auditor': { until: '2027-02-10' } })])
  assert.equal(f.who('an-auditor'), 'an-auditor out', 'a new line as a guest is no way past Security')
  await step('2027-01-23', auditor)
  assert.deepEqual(await f.tell([], '4712'), [404, { error: '4712 is not in yet: their time as a guest is over', serial: 2, is: { 4712: '4712 is not in yet: their time as a guest is over' } }])
  await step('2027-01-24', auditor, team('merchants', { 'ines-carvalho': { role: 'approver', playedBy: 'an-auditor' } }))
  assert.equal(f.who('an-auditor'), 'an-auditor in', 'in a team they are one of us')
})

test('the visit ends in the same change that gives the account a new name, or the name to another account', async t => {
  const at = (accounts: object, ...guests: string[]) => whatOrgSays(org(accounts, checkout, security, ['guests.yaml', JSON.stringify(Object.fromEntries(guests.map(name => [name, { until: '2027-01-20' }])))]), read, new Date('2026-12-25T12:00:00Z')), f = await program(t, at({ 'an-auditor': 4712 }, 'an-auditor'))
  f.now.org = at({ 'a-new-name': 4712, 'an-auditor': 77 }); await f.people.look()
  assert.equal(f.who('a-new-name', 'an-auditor'), 'a-new-name out, an-auditor in', 'at once, and not with the next look')
  f.now.org = at({ 'a-new-name': 77, 'an-auditor': 4712 }, 'an-auditor'); await f.people.look()
  assert.equal(f.who('a-new-name', 'an-auditor'), 'a-new-name in, an-auditor in', 'a new line as a guest')
  f.now.org = at({ 'an-auditor': 77, 'a-new-name': 4712 }, 'a-new-name'); await f.people.look()
  assert.deepEqual([f.who('a-new-name', 'an-auditor'), f.user('a-new-name').groups.toSorted()], ['a-new-name in, an-auditor in', ['guests', 'me-a-new-name']], 'they are a guest under the new name')
  // Or to one of a team.
  const played = (accounts: object) => whatOrgSays(org(accounts, team('checkout', { 'leila-haddad': { role: 'engineer', playedBy: 'a-guest' }, 'sofia-marques': 'approver', 'yuki-tanaka': 'approver', 'owen-price': 'engineer', 'ben-whitfield': 'product' }), security), read)
  f.now.org = at({ 'a-guest': 4713 }, 'a-guest'); await f.people.look(); f.now.org = played({ 'a-guest': 78 }); await f.people.look(); f.now.org = played({ 'a-guest': 78, 'another-name': 4713 }); await f.people.look()
  assert.equal(f.who('a-guest', 'another-name'), 'a-guest in, another-name out')
  // Whoever gets a team is one of us, also under a new name, and stays so with a number alone.
  f.now.org = at({ 'one-more': 4714 }, 'one-more'); await f.people.look(); f.now.org = played({ 'a-guest': 4714 }); await f.people.look(); f.now.org = at({ 'a-guest': 4714 }); await f.people.look()
  assert.equal(f.who('one-more', 'a-guest'), 'one-more out, a-guest in')
  // A list that asks about somebody comes before the look that ends the visit.
  f.now.org = at({ 'the-last-one': 4715 }, 'the-last-one'); await f.people.look(); f.now.org = at({ 'the-last-one': 4715 })
  assert.match(JSON.stringify(await f.tell([], '4715')), /^\[404,.*their time as a guest is over/)
})

test('that somebody was a guest stays written down: after the next guest of this name, and when all stand-ins get new passwords', async t => {
  const at = (accounts: object, ...guests: string[]) => whatOrgSays(org(accounts, checkout, security, ['guests.yaml', JSON.stringify(Object.fromEntries(guests.map(name => [name, { until: '2027-01-20' }])))]), read, new Date('2026-12-25T12:00:00Z')), f = await program(t, at({ 'an-auditor': 4712 }, 'an-auditor'))
  for (const next of [at({ 'a-reader': 14 }), at({ 'an-auditor': 4713 }, 'an-auditor'), at({ 'a-reader': 14 }), at({ 'another-name': 4712, 'one-more': 4713, 'a-reader': 14 })]) { f.now.org = next; await f.people.look() }
  assert.equal(f.who('another-name', 'one-more', 'a-reader'), 'another-name out, one-more out, a-reader in')
  f.now.org = at({ 'an-auditor': 4712 }); f.user('an-auditor').attributes.mark = ['of another seed']; await f.people.look(); await f.begin().look()
  assert.equal(f.who('an-auditor'), 'an-auditor out')
})

test('whoever was a guest before we wrote numbers down stays out by the name', async t => {
  const f = await program(t, whatOrgSays(org({}, checkout, security), read))
  f.users.set('u99', { id: 'u99', username: 'an-auditor', enabled: false, attributes: { putOut: ['was a guest'] }, groups: [], federatedIdentities: [], credentials: [] })
  f.now.org = whatOrgSays(org({ 'an-auditor': 4712, 'a-reader': 14 }, checkout, security), read); await f.people.look()
  assert.equal(f.who('an-auditor', 'a-reader'), 'an-auditor out, a-reader in')
})

test('a name that changes hands gives the new owner nothing', async t => {
  const f = await fake(t)
  await bringInStep(whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read), f.keycloak, '', nobody)
  f.user('a-real-account').credentials.push({ id: 'k1', type: 'webauthn' }); f.log.length = 0
  await bringInStep(whatOrgSays(org({ 'a-real-account': 9999 }, checkout, security), read), f.keycloak, '', nobody)
  assert.equal(f.user('a-real-account').federatedIdentities[0].userId, '9999')
  assert.deepEqual([f.user('a-real-account').credentials, f.user('a-real-account').enabled], [[], true])
  assert.deepEqual(f.log.map(l => l.replace(/a-real-account\/?/, '')), ['PUT /users/', 'POST /users/logout', 'DELETE /users/credentials/k1', 'DELETE /users/federated-identity/github', 'POST /users/federated-identity/github', 'PUT /users/'], 'it is shut while it goes from one to the other')
})

test('a broken file changes nobody in that team, and too many are held', async t => {
  const f = await fake(t), step = async (said: Said, agreed = '') => (await bringInStep(said, f.keycloak, agreed, nobody)).done
  await step(whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read))
  const broken = whatOrgSays(org({ 'a-real-account': 4711 }, ['teams/checkout.yaml', '{ not yaml'], team('security', { 'amara-mensah': 'security', 'daniel-cho': 'approver' })), read)
  assert.deepEqual(await step(broken), ['daniel-cho is put right'])
  assert.equal(f.user('leila-haddad').enabled, true)
  const three = whatOrgSays(org({ 'a-real-account': 4711 }, team('checkout', { 'sofia-marques': 'approver', 'leila-haddad': { role: 'engineer', playedBy: 'a-real-account' } }), security), read)
  assert.match((await step(three))[0], /^HELD.*ben-whitfield,owen-price,yuki-tanaka$/)
  assert.equal(f.user('ben-whitfield').enabled, true)
  assert.equal((await step(three, 'ben-whitfield,owen-price,yuki-tanaka')).length, 3)
  assert.equal(f.user('ben-whitfield').enabled, false)
  await assert.rejects(step(whatOrgSays(org({}, checkout, security), read)), /accounts.yaml is empty/)
})

test('the list counts for the accounts too that a look leaves alone, and the answer names what else keeps somebody shut', async t => {
  const all = (accounts: object, ...files: (readonly [string, string])[]) => whatOrgSays(org(accounts, ...(files.length ? files : [checkout]), security), read), f = await program(t, all({ 'a-real-account': 4711 }))
  // Too many go at once, so nobody is taken out until Security agrees. The older account of the same number is open too.
  f.now.org = all({ 'a-new-name': 4711 }, team('checkout', { 'sofia-marques': 'approver', 'leila-haddad': { role: 'engineer', playedBy: 'a-new-name' } })); await f.people.look()
  assert.equal(f.who('a-real-account', 'a-new-name'), 'a-real-account in, a-new-name in')
  assert.deepEqual(f.people.state.problems.filter(p => p.startsWith('HELD')), ['HELD, too many would go. One of Security has to agree to exactly: a-real-account,ben-whitfield,owen-price,yuki-tanaka'], '/ready says it too')
  await f.tell(['4711', 'owen-price'])
  assert.equal(f.who('a-real-account', 'a-new-name', 'owen-price', 'yuki-tanaka'), 'a-real-account out, a-new-name out, owen-price out, yuki-tanaka in')
  assert.deepEqual(await f.tell([], 'owen-price'), [404, { error: 'owen-price is not in yet: company-org has no line for them that somebody can read', serial: 2, is: { 'owen-price': 'owen-price is not in yet: company-org has no line for them that somebody can read' } }])
  f.now.org = all({ 'a-real-account': 4711 }); await f.people.look()
  f.now.org = all({ 'a-real-account': 77 }, team('checkout', { 'sofia-marques': 'approver' }))
  assert.match(JSON.stringify(await f.tell([], '77')), /^\[404,.*too many would go at once, and nobody from Security has agreed yet/)
  f.now.agreed = f.people.state.problems.find(p => p.startsWith('HELD'))!.split('exactly: ')[1]!
  assert.equal((await f.people.take(paper({ ...JSON.parse(String(f.list.lines[APPROVAL])), asks: ['77'] })))[0], 200, 'Security agrees, and the same list comes again: that is a look of its own')
  // A team file that nobody can read.
  f.now.org = all({ 'a-real-account': 4711 }); await f.people.look()
  f.now.org = all({ 'a-real-account': 4711 }, ['teams/checkout.yaml', '{ not yaml']); await f.people.look()
  await f.tell(['owen-price'])
  assert.equal(f.who('owen-price', 'yuki-tanaka'), 'owen-price out, yuki-tanaka in')
  assert.match(JSON.stringify(await f.tell([], 'owen-price')), /^\[404,.*the file of their team can't be read/)
  f.now.org = all({ 'a-real-account': 4711 }, team('checkout', { ...JSON.parse(checkout[1]).members, 'owen-price': { role: 'engineer', away: '2099-01-01' } }))
  assert.match(JSON.stringify(await f.tell([], 'owen-price')), /their line says that they are away/)
  assert.match(JSON.stringify(await f.tell([], '815')), /^\[404,.*company-org has no line for them/)
  f.now.org = new Error('github.com does not answer: EAI_AGAIN')
  assert.deepEqual([(await f.tell(['yuki-tanaka']))[0], f.who('yuki-tanaka')], [200, 'yuki-tanaka out'], 'whoever has to go does not wait for GitHub')
  assert.match(JSON.stringify(await f.tell([], 'yuki-tanaka')), /^\[404,.*EAI_AGAIN/)
})

test('nobody can read the list: then nobody new comes in, and whoever loses their line still goes', async t => {
  const f = await program(t, whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read)), later = whatOrgSays(org({ 'b-real-account': 4712 }, checkout, security), read)
  const broken: [Record<string, string>, RegExp][] = [[{}, /people-out has no approval.yaml yet.*Then write an empty list: kubectl --context k3d-platform -n sign-in patch configmap people-out --type merge -p '{"data":{"approval.yaml":"out: {}"}}'$/], [{ [APPROVAL]: 'owen-price: by hand' }, /does not say who is out/], [{ [APPROVAL]: '{' }, /Nobody can tell/]]
  for (const [lines, says] of broken) { f.list.lines = lines; f.list.version++; await assert.rejects(f.people.look(), says) }
  f.now.org = later; f.list.away = true
  await assert.rejects(f.people.look(), /^Error: Nobody can tell who is out, so nobody new comes in. Kubernetes answers 500 to GET people-out$/)
  assert.equal(f.who('a-real-account', 'b-real-account', 'yuki-tanaka'), 'a-real-account out, b-real-account out, yuki-tanaka in')
  assert.ok(f.said.includes('b-real-account is new, and not in: nobody can tell who is out'))
  assert.equal((await f.tell(['owen-price']))[0], 503, 'and Pave brings a list again until it is written down')
  assert.equal(f.who('owen-price'), 'owen-price in')
  Object.assign(f.list, { away: false, lines: { [APPROVAL]: '{', out: '' } })
  assert.equal((await f.tell(['owen-price']))[0], 200, 'a new list takes the place of one that nobody can read')
  await f.people.look()
  assert.equal(f.who('b-real-account', 'owen-price'), 'b-real-account in, owen-price out')
})

test('the list from before this one: a new list counts, and nobody new comes in until somebody has compared the two', async t => {
  const f = await program(t, whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read)), now = f.now.org as Said
  f.list.lines.out = 'b-real-account: put out\nnumber 4712: put out\n'; f.list.version++
  f.now.org = whatOrgSays(org({ 'a-real-account': 4711, 'b-real-account': 4712 }, checkout, security), read); await f.people.look()
  assert.equal(f.who('a-real-account', 'b-real-account'), 'a-real-account in, b-real-account out')
  assert.match(f.people.state.problems.join(), /^"out" in people-out is the list from before.*Then take it away: kubectl .*'{"data":{"out":null}}'$/)
  assert.deepEqual([(await f.tell(['4711']))[0], f.who('a-real-account')], [200, 'a-real-account out'])
  assert.match(JSON.stringify(await f.tell([], '4711')), /^\[404,.*4711 is not in yet: .*the list from before/)
  f.list.lines.out = ''; f.list.version++; await f.people.look()
  assert.deepEqual([f.who('a-real-account', 'b-real-account'), f.people.state.problems], ['a-real-account in, b-real-account in', now.problems])
})

test('the list is read once more right before an account opens', async t => {
  const away = (until?: string) => whatOrgSays(org({ 'a-real-account': 4711 }, team('checkout', { 'owen-price': until ? { role: 'engineer', away: until } : 'engineer', 'sofia-marques': 'approver' }), security), read), f = await program(t, away('2099-01-01'))
  // Somebody puts Owen out by hand, in a second process, after this look has begun.
  let reads = 0
  f.list.read = () => { if (++reads === 2) f.list.lines['owen-price'] = 'T by amara-mensah, by hand' }
  f.now.org = away(); await f.people.look()
  assert.deepEqual([reads > 1, f.who('owen-price')], [true, 'owen-price out'])
  // Or in the moment between this reading and the opening.
  f.now.org = away('2099-01-01'); delete f.list.lines['owen-price']; f.list.read = () => {}; f.list.version++; await f.people.look()
  const mend = f.keycloak.mend.bind(f.keycloak)
  f.keycloak.mend = async (p, now, open) => { if (p.name === 'owen-price' && open) { f.list.lines['owen-price'] = 'T by amara-mensah, by hand'; f.list.version++ } return mend(p, now, open) }
  f.log.length = 0; f.now.org = away(); await f.people.look()
  assert.deepEqual([f.log.filter(l => l === 'PUT /users/owen-price').length, f.who('owen-price')], [2, 'owen-price out'], 'it was open for a moment, and this same look shuts it')
})

test('a database that comes back from its copy brings nobody back in', async t => {
  const f = await program(t, whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read))
  await f.tell(['4711'])
  const before = f.user('a-real-account'); before.enabled = true
  await f.begin().look()
  assert.equal(f.who('a-real-account'), 'a-real-account out')
  // Without a new start of this program, it sees that when it compares all of it, every ten minutes. And no answer says "shut" from memory.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() }); before.enabled = true; t.mock.timers.tick(600_000); await f.people.look()
  assert.equal(f.who('a-real-account'), 'a-real-account out')
  before.enabled = true; t.mock.timers.tick(11_000)
  assert.deepEqual([await f.people.take(paper({ serial: 1, out: { 4711: 'T by amara-mensah' }, asks: ['4711'] })), f.who('a-real-account')], [[200, { serial: 1, is: { 4711: 'shut' } }], 'a-real-account out'])
})

test('every ten minutes all is compared, and what somebody changed by hand in Keycloak goes back', async t => {
  const f = await program(t, whatOrgSays(org({ 'a-real-account': 4711, 'a-reader': 14 }, checkout, security), read)); f.now.org = whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read); await f.people.look()
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() }); f.user('a-reader').enabled = true; await f.people.look()
  assert.equal(f.who('a-reader'), 'a-reader in')
  t.mock.timers.tick(601_000); await f.people.look()
  assert.equal(f.who('a-reader'), 'a-reader out')
})

test('the list is silent for one look: whoever was new in it comes in with the next one', async t => {
  const f = await program(t, whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read))
  f.list.read = () => { f.list.away = true }      // after the first time that this look reads it
  f.now.org = whatOrgSays(org({ 'a-real-account': 4711, 'a-reader': 14 }, checkout, security), read); await f.people.look().catch(() => {})
  assert.ok(f.said.includes('a-reader is new, and not in: nobody can tell who is out'), f.said.join('\n'))
  Object.assign(f.list, { read: () => {}, away: false }); await f.people.look()
  assert.equal(f.who('a-reader'), 'a-reader in')
})

test('two troubles at once, and both are named', async t => {
  const f = await program(t, whatOrgSays(org({}, checkout, security), read)); f.away.for = '/logout'; await f.tell(['owen-price'])
  f.now.org = new Error('github.com does not answer: EAI_AGAIN')
  await assert.rejects(f.people.look(), /^Error: owen-price is not shut yet: POST .*\. github\.com does not answer: EAI_AGAIN$/)
  assert.match(f.people.state.trouble, /owen-price.*EAI_AGAIN/)
})

test('two who write the list at the same moment: nothing of it gets lost', async t => {
  const f = await program(t, whatOrgSays(org({}, checkout, security), read)), mine = paper({ serial: 2, out: {}, asks: [] })
  let once = true
  f.list.read = () => { if (once) { once = false; queueMicrotask(() => { f.list.lines[APPROVAL] = '{"serial": 3, "out": {"owen-price": "T by amara-mensah"}}'; f.list.version++ }) } }
  assert.equal((await f.people.take(mine))[0], 503, 'it was another list when we began to read, so Pave brings ours again')
  assert.deepEqual([(await f.people.take(mine))[0], JSON.parse(f.list.lines[APPROVAL]!).serial], [410, 3])
})

test('one account that can not be shut holds up nobody else and no other list, and the answer says so of whoever it asks about', async t => {
  const f = await program(t, whatOrgSays(org({}, checkout, security), read)), shut = f.keycloak.shut.bind(f.keycloak), is = { 'sofia-marques': 'sofia-marques is not shut yet: 500', 'owen-price': 'shut' }
  f.keycloak.shut = async (now, was) => { if (now.name === 'sofia-marques') throw new Error('500'); return shut(now, was) }
  assert.deepEqual(await f.tell(['sofia-marques', 'owen-price'], 'sofia-marques'), [404, { error: is['sofia-marques'], serial: 1, is }], 'the list counts, so Pave does not bring it again, and carries the next one')
  assert.deepEqual(await f.tell(['sofia-marques', 'owen-price'], 'owen-price'), [200, { serial: 2, is }])
  assert.equal(f.who('sofia-marques', 'owen-price'), 'sofia-marques in, owen-price out')
  await assert.rejects(f.people.look(), /^Error: sofia-marques is not shut yet: 500$/)
  f.keycloak.shut = shut
  await f.people.look()
  assert.deepEqual([f.who('sofia-marques'), f.people.state.trouble], ['sofia-marques out', ''], 'and the next look shuts it, whether Pave comes or not')
  // An account can be shut, and its sessions still live: the first try stopped halfway.
  f.away.for = '/logout'
  assert.equal((await f.tell(['sofia-marques', 'owen-price', 'yuki-tanaka'], 'yuki-tanaka'))[0], 404)
  assert.deepEqual([f.who('yuki-tanaka'), f.user('yuki-tanaka').sessions], ['yuki-tanaka out', ['a tab']])
  f.away.for = ''; f.said.length = 0; await f.people.look()
  assert.deepEqual([f.user('yuki-tanaka').sessions, f.said[0]], [[], 'yuki-tanaka is out: T by amara-mensah'])
  f.away.now = true
  assert.equal((await f.tell(['ben-whitfield'], 'ben-whitfield'))[0], 503, 'the whole sign-in is silent, and that is over soon: Pave brings it again')
})

test('what somebody did by hand survives every list, and a line that keeps nobody out is named', async t => {
  const f = await program(t, whatOrgSays(org({ 'a-real-account': 4711 }, checkout, security), read))
  f.list.lines['4711'] = ''; f.list.version++
  await f.people.look()
  assert.equal(f.who('a-real-account'), 'a-real-account out', 'a line without a word counts too')
  assert.match(JSON.stringify(await f.tell([], '4711')), /4711 is not in yet: they are on the list of those who are out: by hand/)
  assert.equal(f.people.state.problems.length, 0)
  Object.assign(f.list.lines, { 'A-Real-Account': 'by hand', '4712': 'by hand', 'Yuki-Tanaka': 'by hand', 'Owen-Prise': 'by hand' }); f.list.version++
  await f.people.look()
  assert.equal(f.who('yuki-tanaka'), 'yuki-tanaka out', 'capitals do no harm')
  assert.deepEqual(f.people.state.problems.map(p => p.split('.')[0]), ['people-out: "A-Real-Account" is a real account, and only its number counts', 'people-out: "Owen-Prise" fits nobody in company-org', 'people-out: no account in company-org has the number 4712'])
  assert.match(f.people.state.problems[1]!, /'{"data":{"Owen-Prise":null}}'$/, 'the command has the line as it stands there, or it takes nothing away')
  assert.deepEqual(strayLines(readList({ [APPROVAL]: '{"serial": 7, "out": {"99": "T by amara-mensah", "gone-long-ago": "T"}}' }), f.now.org as Said), { wrong: [], idle: [] }, 'whoever the approval service names may have no line any more')
  assert.match(strayLines(readList({ [APPROVAL]: 'out: {}', 'owen-price': 'by hand' }), whatOrgSays(org({}, ['teams/checkout.yaml', '{ not yaml'], security), read)).wrong.join(), /"owen-price" fits nobody in company-org\. Teams that can't be read: checkout\. Mend them first/)
  for (const text of ['out: [leila-haddad]', 'out: leila-haddad', 'out:']) assert.throws(() => readList({ [APPROVAL]: text }), /does not say who is out/)
})

test('the second way starts the same image as the first, and that image has its program built in', () => {
  const image = (file: string) => /image: (\S+\/pavedroads\/people\S*)/.exec(readFileSync(join(import.meta.dirname, '..', file), 'utf8'))?.[1]
  assert.match(image('30-people.yaml')!, /^store\.pavedroads\.internal\/.*@sha256:[0-9a-f]{64}$/)
  assert.equal(image('files-only.yaml'), image('30-people.yaml'))
  assert.match(readFileSync(join(import.meta.dirname, '../files-only.yaml'), 'utf8'), /args: \[files, /)
})

/** company-org as the two addresses of GitHub answer it, in a file (no-network.ts). */
function packed(folder: string, files: Map<string, string>) {
  mkdirSync(join(folder, 'company-org-x/teams'), { recursive: true })
  for (const [path, text] of files) writeFileSync(join(folder, 'company-org-x', path), text)
  execFileSync('tar', ['-czf', join(folder, 'org-new.tgz'), '-C', folder, 'company-org-x']); renameSync(join(folder, 'org-new.tgz'), join(folder, 'org.tgz'))
}

test('the second way: everybody goes into files before Keycloak starts, and whoever is out stays out', async () => {
  const folder = fresh('files-'), members = { ...JSON.parse(checkout[1]).members, 'ben-whitfield': { role: 'product', away: '2099-01-01' } }
  packed(folder, org({ 'a-real-account': 4711, 'an-auditor': 4712, 'a-second-account': { number: 4713, person: 'a-real-account' }, 'a-reader': 14 }, team('checkout', members), security, team('merchants', { 'ines-carvalho': { role: 'approver', playedBy: 'a-second-account' }, 'marta-silva': { role: 'engineer', playedBy: 'a-reader' } }))); mkdirSync(join(folder, 'to'))
  writeFileSync(join(folder, 'seed'), 'seed\n')
  /** As Kubernetes mounts the list: a file for each line, and folders of its own that begin with two dots. */
  const write = (lines?: Record<string, string>) => {
    const list = join(folder, 'out'); rmSync(list, { recursive: true, force: true })
    if (lines) { mkdirSync(join(list, '..data'), { recursive: true }); for (const [who, word] of Object.entries(lines)) writeFileSync(join(list, who), word) }
    return spawnSync(process.execPath, ['--import', './no-network.ts', 'main.ts', 'files', join(import.meta.dirname, '..'), join(folder, 'to')], { cwd: import.meta.dirname, encoding: 'utf8', env: { ...process.env, COMPANY_ORG_TGZ: join(folder, 'org.tgz'), SEED_FILE: join(folder, 'seed'), OUT_FOLDER: list } })
  }
  const list = JSON.stringify({ serial: 7, out: { 4711: '2026-12-25T03:00:00.000Z by amara-mensah', 'gone-long-ago': 'T' } }), wrong: [Record<string, string> | undefined, RegExp][] = [
    [undefined, /ENOENT/], [{}, /has no approval.yaml yet/], [{ [APPROVAL]: '- owen-price\n' }, /does not say who is out/], [{ [APPROVAL]: 'out: {' }, /Nobody can tell/], [{ [APPROVAL]: list, out: 'owen-price: "T by amara-mensah"' }, /is the list from before/],
    [{ [APPROVAL]: list, 'A-Real-Account': 'by hand' }, /A-Real-Account.. is a real account, and only its number counts. Write 4711 instead/], [{ [APPROVAL]: list, 'Owen-Prise': 'by hand' }, /Owen-Prise.. fits nobody in company-org.*take this one away too: kubectl .*Owen-Prise.*null/], [{ [APPROVAL]: list, 'number-4711': 'by hand' }, /number-4711.. fits nobody/], [{ [APPROVAL]: list, '04711': 'by hand' }, /04711.. fits nobody/],
  ]
  for (const [lines, says] of wrong) {
    const no = write(lines)
    assert.deepEqual([no.status, readdirSync(join(folder, 'to'))], [1, []], 'without a list that somebody can read nobody comes in, and not with a wrong line either')
    assert.match(no.stdout, /Nobody can tell who is out, so nobody comes in/); assert.match(no.stdout, says)
  }
  const written = (name: string) => JSON.parse(readFileSync(join(folder, 'to', name), 'utf8')), shut = () => written('pavedroads-users-1.json').users.filter((u: any) => !u.enabled).map((u: any) => u.username).sort()
  const { status, stdout } = write({ [APPROVAL]: list, 'owen-price': '', 'yuki-tanaka': 'put out by hand', 4999: 'put out by hand', 'sofia-marques': `T. ${FORGOTTEN}` })
  assert.equal(status, 0, 'somebody was put out by hand, and then their line went too: that shuts nobody else out')
  assert.match(stdout, /no account in company-org has the number 4999\. Is it a mistake\? .*sofia-marques stays out.*A number without a team opens nothing here, because nobody can tell whether they were a guest: an-auditor.*13 people are written down for Keycloak, and 7 of them stay out/s)
  const { users } = written('pavedroads-users-1.json'), groups = written('pavedroads-realm.json').groups.map((g: any) => `/${g.name}`)
  assert.equal(users.length, 13)
  assert.deepEqual(shut(), ['a-real-account', 'a-second-account', 'an-auditor', 'ben-whitfield', 'owen-price', 'sofia-marques', 'yuki-tanaka'], 'the number counts, whatever the account is called now, and a line without a word counts too')
  assert.deepEqual(users.find((u: any) => u.username === 'a-real-account').federatedIdentities, [{ identityProvider: 'github', userId: '4711', userName: '4711' }])
  for (const u of users) for (const g of u.groups) assert.ok(groups.includes(g), `Keycloak refuses a person whose group ${g} does not exist`)
  assert.ok(written('pavedroads-users-0.json').users.length)
  assert.equal(write({ [APPROVAL]: 'out: {github.a-reader: T}' }).status, 0)
  assert.deepEqual(shut(), ['a-reader', 'an-auditor', 'ben-whitfield'], 'nobody knew the number when they were put out')
  assert.equal(write({ [APPROVAL]: 'out: {}' }).status, 0)
  assert.deepEqual(shut(), ['an-auditor', 'ben-whitfield'], 'an empty list, written by hand')
})

test('the two people of the only check with a real Keycloak are both open', () => {
  const folder = fresh('two-'); writeFileSync(join(folder, 'seed'), 'seed\n')
  execFileSync(process.execPath, [join(import.meta.dirname, '../check/two-people.ts'), folder], { env: { ...process.env, SEED_FILE: join(folder, 'seed') } })
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'pavedroads-users-1.json'), 'utf8')).users.map((u: any) => [u.username, u.enabled]), [['leila-haddad', true], ['a-real-account', true]])
})

test('the whole program: reads company-org, brings the sign-in in step, and goes by a signed list and by what is done by hand', async t => {
  const f = await fake(t), folder = fresh('main-')
  writeFileSync(join(folder, 'seed'), 'seed\n')
  writeFileSync(join(folder, 'keys.json'), JSON.stringify(KEYS))
  const port = await freePort(), of = { cwd: import.meta.dirname, env: { ...process.env, COMPANY_ORG_TGZ: join(folder, 'org.tgz'), REALM: f.realm, PASS_FILE: f.file, SEED_FILE: join(folder, 'seed'), AGREED_FILE: join(folder, 'none'), OUT_LIST: f.address, CLUSTER_PASS_FILE: f.file, SIGNERS_FILE: join(folder, 'keys.json'), HOST: '127.0.0.1', PORT: String(port), EVERY_MS: '50' } }
  let said = ''
  const start = () => { const child = spawn(process.execPath, ['--import', './no-network.ts', 'main.ts'], { ...of, stdio: ['ignore', 'pipe', 'inherit'] }); t.after(() => child.kill()); child.stdout.on('data', d => { said += d }); return child }, child = start()
  const until = async (what: () => unknown) => { for (let i = 0; i < 200 && !await what(); i++) await new Promise(done => setTimeout(done, 50)); assert.ok(await what(), said) }
  await until(() => said)
  await new Promise(done => setTimeout(done, 300))
  assert.deepEqual(said.match(/"text":".*?"/g), ['"text":"github.com does not answer: EAI_AGAIN"'], 'once, and with a name')
  packed(folder, org({ 'a-real-account': 4711 }, checkout, security))
  await until(() => f.users.size === 8 && said.includes('it works again'))
  const send = async (one: string) => { const answer = await fetch(`http://127.0.0.1:${port}/v1/orders`, { method: 'POST', body: one }); return [answer.status, await answer.json()] as [number, any] }
  const code = async (more: object, typ?: string) => (await send(paper(more, typ)))[0]
  const ready = async () => { const answer = await fetch(`http://127.0.0.1:${port}/ready`); return [answer.status, await answer.json()] as [number, any] }
  await until(async () => (await ready())[0] === 200)
  const T = 'T by amara-mensah', one = paper({ serial: 10, out: { 'owen-price': T } })
  f.away.now = true
  assert.equal((await send(one))[0], 503, 'Pave brings it again')
  assert.match(String(f.list.lines[APPROVAL]), /"owen-price": "T by amara-mensah"/, 'it is written down before an account changes, so the next look shuts it, whether Pave comes back or not')
  await until(async () => /503/.test((await ready())[1].trouble)); f.away.now = false; await until(async () => (await ready())[1].trouble === '')
  assert.deepEqual(await send(one), [200, { serial: 10, is: { 'owen-price': 'shut' } }])
  assert.equal(f.user('owen-price').enabled, false)
  assert.equal(await code({ serial: 9 }), 410)
  for (const wrong of [{ aud: 'pave' }, { iss: 'pave' }]) assert.equal(await code({ serial: 11, ...wrong }), 403)
  assert.equal(await code({ serial: 11, order: 'in', name: 'owen-price', by: 'amara-mensah' }, 'order+jwt'), 403, 'an order about one name, as it was before')
  assert.equal((await fetch(`http://127.0.0.1:${port}/v1/orders`, { method: 'POST', body: 'x'.repeat(200_001) })).status, 413)
  for (const wrong of [{ out: undefined }, { serial: 'x' }, { out: 'owen-price' }, { asks: 'owen-price' }, { asks: undefined }, { after: undefined }]) assert.equal(await code({ serial: 11, ...wrong }), 400)
  const now = Math.floor(Date.now() / 1000)
  assert.equal(await code({ serial: 11, iat: now - 200, exp: now - 100 }), 403, 'its time is over')
  assert.equal(await code({ serial: 11, exp: undefined }), 403, 'a paper that never ends')
  assert.equal(await code({ serial: 11, exp: now + 600, out: { 'owen-price': T } }), 200, 'how long a paper lives is written in it, and nowhere here')
  // By hand, in a second process beside this one.
  const byHand = async (...words: string[]) => { const run = spawn(process.execPath, ['--import', './no-network.ts', 'main.ts', ...words], { ...of, stdio: ['ignore', 'pipe', 'inherit'] }); let out = ''; run.stdout.on('data', d => { out += d }); const status = await new Promise(done => run.once('close', done)); return [status, out] as const }
  const out = await byHand('out', 'A-Real-Account', 'amara-mensah')
  assert.equal(out[0], 0, out[1]); assert.match(out[1], /4711 is on the list of those who are out now. amara-mensah says so.*\n.*a-real-account is out: by hand/)
  assert.deepEqual([f.user('a-real-account').enabled, /^20.*Z by amara-mensah, by hand$/.test(String(f.list.lines['4711']))], [false, true])
  assert.equal((await byHand('out', 'yuki-tanaka', 'amara-mensah'))[0], 0)
  assert.deepEqual(await send(paper({ serial: 12, asks: ['owen-price'] })), [200, { serial: 12, is: { 'owen-price': 'open' } }])
  assert.deepEqual([f.user('owen-price').enabled, f.user('a-real-account').enabled, f.user('yuki-tanaka').enabled], [true, false, false], 'a list takes away nothing that somebody did by hand')
  assert.equal((await byHand('in', '4711', 'amara-mensah'))[0], 0)
  f.list.lines['Yuki-Tanaka'] = 'with capitals, by hand'; assert.equal((await byHand('in', 'yuki-tanaka', 'amara-mensah'))[0], 0)
  await until(() => f.user('a-real-account').enabled && f.user('yuki-tanaka').enabled)
  assert.equal((await byHand('out', 'github.A-Reader', 'amara-mensah'))[0], 0); assert.deepEqual(Object.keys(f.list.lines), [APPROVAL, 'github.a-reader'], 'somebody whose number nobody here knows')
  const two = ['a-real-account', 'owen-price'], out13 = { serial: 13, out: { 4711: T, 'owen-price': T } }
  assert.equal(await code(out13), 200)
  for (const who of two) assert.equal((await byHand('in', who, 'amara-mensah'))[0], 0)
  await until(() => two.every(who => f.user(who).enabled))
  assert.equal(await code({ serial: 12, out: { 4711: T } }), 410, 'an older list stays older, however many came in by hand')
  assert.equal(await code(out13), 200)
  assert.deepEqual(two.map(who => f.user(who).enabled), [false, false], 'the approval service still says that they are out, and it sends the same list each hour')
  // Somebody else writes the list at the same moment, and an account can't be shut. Whoever does it by hand reads both.
  f.list.read = () => queueMicrotask(() => { f.list.version++ }); const late = await byHand('in', '4711', 'amara-mensah'); f.list.read = () => {}
  assert.deepEqual([late[0], /Kubernetes answers 409/.test(late[1]), JSON.parse(String(f.list.lines[APPROVAL])).out[4711]], [1, true, T])
  f.away.for = `${f.user('sofia-marques').id}/credentials`; const open = await byHand('out', 'sofia-marques', 'amara-mensah'); f.away.for = ''
  assert.equal(open[0], 1); assert.match(open[1], /This did not work: sofia-marques is not shut yet/)
  for (const [words, says] of [[['out', 'nobody-of-ours', 'amara-mensah'], /say the number that GitHub gave it/], [['out', '4711'], /Who, and who says so/]] as const) { const [status, text] = await byHand(...words); assert.equal(status, 1); assert.match(text, says) }
  delete f.list.lines[APPROVAL]; f.list.version++
  assert.match((await byHand('in', '4711', 'amara-mensah'))[1], /people-out has no approval.yaml yet.*Then write an empty list: kubectl/)
  const { publicKey: another } = generateKeyPairSync('ed25519'); rmSync(join(folder, 'keys.json'))
  assert.equal(await code({ serial: 14 }), 404, 'nobody has brought the public keys yet: that is no refusal, and Pave comes back')
  writeFileSync(join(folder, 'keys.json'), JSON.stringify({ keys: [{ ...another.export({ format: 'jwk' }), kid: 'calls', alg: 'EdDSA' }] }))
  assert.equal(await code({ serial: 14 }), 403, 'the approval machine has a new key, and the old one counts no more')
  const proved = async (n: string) => (await (await fetch(`http://127.0.0.1:${port}/v1/proved/${n}`)).json() as any).proved
  assert.deepEqual([await proved('815'), await proved('816'), await proved('4711')], [true, false, false], 'who tried to come in without a line has proved their number')
  // GitHub is silent, this program begins anew, and somebody has to go. It is not ready, and the Service brings it the list all the same.
  child.kill(); rmSync(join(folder, 'org.tgz')); writeFileSync(join(folder, 'keys.json'), JSON.stringify(KEYS)); Object.assign(f.list.lines, { [APPROVAL]: 'out: {}' }); f.list.version++; f.user('owen-price').enabled = true; said = ''
  start(); await until(() => said)
  assert.equal((await ready())[0], 503)
  assert.deepEqual([(await send(paper({ serial: 15, out: { 'owen-price': T }, asks: ['owen-price'] })))[0], f.user('owen-price').enabled], [200, false])
  assert.match(readFileSync(join(import.meta.dirname, '../30-people.yaml'), 'utf8'), /kind: Service\nmetadata: .*\nspec:\n  publishNotReadyAddresses: true/)
})
