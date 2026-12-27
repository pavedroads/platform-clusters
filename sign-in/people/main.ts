// Every 30 seconds: who is out, and did main of `company-org` move? Then bring the sign-in in step. Every ten minutes compare all, moved or not.
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { parse } from 'yaml'
import { account, Keycloak, reach } from './keycloak.ts'
import { APPROVAL, type List, linesFor, OutList, readList, strayLines } from './list.ts'
import { headOf, onlyANumber, untar, whatOrgSays } from './org.ts'
import { People } from './people.ts'
import { keepOut } from './step.ts'

const env = (name: string, otherwise?: string) => process.env[name] ?? otherwise ?? (() => { throw new Error(`${name} is not set`) })()
const repository = env('COMPANY_ORG', 'pavedroads/company-org')
const seed = readFileSync(env('SEED_FILE'), 'utf8').trim()
const keycloak = new Keycloak(env('REALM', 'http://keycloak.sign-in.svc.cluster.local:8080/realms/pavedroads'), env('PASS_FILE', '/var/run/secrets/sign-in/token'), seed)
const list = new OutList(env('OUT_LIST', 'https://kubernetes.default.svc/api/v1/namespaces/sign-in/configmaps/people-out'), env('CLUSTER_PASS_FILE', '/var/run/secrets/cluster/token'))
const say = (level: string, text: string) => console.log(JSON.stringify({ at: new Date().toISOString(), level, text }))

async function get(url: string) {
  const answer = await reach(url, { headers: { 'user-agent': 'git/2.52' }, signal: AbortSignal.timeout(15_000) })
  if (!answer.ok) throw new Error(`${new URL(url).host} answered ${answer.status}`)
  return new Uint8Array(await answer.arrayBuffer())
}

const head = async () => headOf(Buffer.from(await get(`https://github.com/${repository}.git/info/refs?service=git-upload-pack`)).toString('latin1'))
const said = async (head: string) => whatOrgSays(untar(await get(`https://codeload.github.com/${repository}/tar.gz/${head}`)), text => parse(text))

// By hand, inside the pod: node main.ts out 4711 amara-mensah. What was done by hand stays until somebody takes it away by hand, whatever the approval service says.
const [word, name = '', by] = process.argv.slice(2)
if (word === 'out' || word === 'in') {
  try {
    if (!name || !by) throw new Error(`Who, and who says so? node main.ts ${word} NAME_OR_NUMBER YOUR_NAME`)
    // A real account goes by its number, or as "github.NAME" while nobody knows that. Only an invented person goes by the name.
    const called = name.toLowerCase(), had = /^(\d+|github\..+)$/.test(called) ? { name: called, number: called, mark: undefined } : (await keycloak.everybody()).get(called), who = had?.mark ? had.name : had?.number
    if (!who) throw new Error(`Nobody has the name ${name} here now. Is it a real account? Then say the number that GitHub gave it`)
    if (word === 'out') {
      await list.write({ [who]: `${new Date().toISOString()} by ${by}, by hand` })
      say('warn', `${who} is on the list of those who are out now. ${by} says so`)
      const { done, failed } = await keepOut(new Map([[who, 'by hand']]), keycloak)
      if (failed.size) throw new Error([...failed.values()].join('. '))
      say('warn', done.join('. ') || 'No account of theirs was open here')
    } else {
      const { lines, version } = await list.lines()
      readList(lines)      // can nobody read it? This says what to do
      const approval = parse(lines[APPROVAL]!)
      delete approval.out[who]
      await list.write({ ...Object.fromEntries(Object.keys(lines).filter(line => line.toLowerCase() === who).map(line => [line, null])), [APPROVAL]: JSON.stringify(approval, null, 1) }, version)
      say('warn', `${who} was let back in by ${by}. The account opens within half a minute, when company-org has a line for it. Does the approval page still say that they are out? Then its next list shuts it again`)
    }
    process.exit(0)
  } catch (error) { say('error', `This did not work: ${(error as Error).message}`); process.exit(1) }
}

// The second way of the sign-in: writes the whole folder that Keycloak reads at its start, with everybody in it. node main.ts files FROM TO
// Is the list of those who are out not there, or is a line of it wrong? Then it writes nothing, so Keycloak does not start and nobody comes in.
// Whose time as a guest is over stands only in the database, and this way has none. So whoever has a number and no team stays out here.
if (word === 'files') {
  const from = name, to = by!, folder = env('OUT_FOLDER', '/etc/people-out'), org = await said(await head()), people = [...org.people.values()]
  let out: List['out']
  try {
    const all = readList(Object.fromEntries(readdirSync(folder).filter(file => !file.startsWith('.')).map(file => [file, readFileSync(join(folder, file), 'utf8')]))), { wrong, idle } = strayLines(all, org)
    for (const line of idle) say('warn', line)
    if (wrong.length) throw new Error(wrong.join('. '))
    out = all.out
  } catch (error) { say('error', `Nobody can tell who is out, so nobody comes in. ${(error as Error).message}`); process.exit(1) }
  const alone = people.filter(onlyANumber), shut = new Set(people.filter(p => p.away || onlyANumber(p) || linesFor(p).some(line => out.has(line))))
  const realm = JSON.parse(readFileSync(join(from, 'pavedroads-realm.json'), 'utf8'))
  realm.groups = [...new Set(people.flatMap(p => p.groups))].sort().map(group => ({ name: group }))
  writeFileSync(join(to, 'pavedroads-realm.json'), JSON.stringify(realm))
  copyFileSync(join(from, 'pavedroads-users-0.json'), join(to, 'pavedroads-users-0.json'))
  writeFileSync(join(to, 'pavedroads-users-1.json'), JSON.stringify({ realm: 'pavedroads', users: people.map(p => account(p, seed, !shut.has(p))) }))
  if (alone.length) say('warn', `A number without a team opens nothing here, because nobody can tell whether they were a guest: ${alone.map(p => p.name).join(', ')}`)
  say('info', `${people.length} people are written down for Keycloak, and ${shut.size} of them stay out`)
  process.exit(0)
}

const signers = env('SIGNERS_FILE', '/etc/people/approval.jwks.json'), agreed = env('AGREED_FILE', '/etc/people/agreed')
const people = new People({ keycloak, list, org: { head, said }, agreed: () => existsSync(agreed) ? readFileSync(agreed, 'utf8').trim() : '', signers: () => JSON.parse(readFileSync(signers, 'utf8')), say })
createServer(async (request, response) => {
  const end = (code: number, body: unknown) => response.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  if (request.url === '/health') return end(200, {})
  if (request.url === '/ready') return end(Date.now() - people.state.looked < 600_000 ? 200 : 503, people.state)
  const asked = /^\/v1\/proved\/([1-9][0-9]{0,18})$/.exec(request.url ?? '')
  if (request.method === 'GET' && asked) return keycloak.proved(asked[1]).then(proved => end(200, { proved }), error => { say('error', String(error)); end(503, {}) })
  if (request.method !== 'POST' || request.url !== '/v1/orders' || !existsSync(signers)) return end(404, {})
  let paper = ''
  for await (const part of request) if ((paper += part).length > 200_000) return end(413, {})      // Pave takes no longer one either
  end(...await people.take(paper))
}).listen(Number(env('PORT', '8080')), process.env.HOST)

let trouble = ''
for (;;) {
  const now = await people.look().then(() => '', error => (error as Error).message)
  if (now !== trouble) say(now ? 'error' : 'info', now || 'it works again')          // once, not every half minute
  trouble = now
  await new Promise(done => setTimeout(done, Number(env('EVERY_MS', '30000'))))
}
