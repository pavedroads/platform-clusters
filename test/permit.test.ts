// Which permit counts in production? Kyverno's own command answers, in the version of the clusters, with our rule as it stands. Our store is played.
// Most of all for the day on which the key service of the approval machine is made again: then each image carries the same permit twice, from the key of before and from the key of today.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { render, security, type Values } from '../rules/render.ts'
import { type Fake, fakeRegistry } from '../stores/filler/test/fake-registry.ts'
import { text } from './files.ts'
import { attach } from './github.ts'

const JUDGE = /'(ghcr\.io\/kyverno\/kyverno-cli:[^']+)'/.exec(readFileSync(new URL('whose-image.test.ts', import.meta.url), 'utf8'))![1]!
const skip = spawnSync('docker', ['version'], { encoding: 'utf8' }).status !== 0 && 'Docker is not on this computer'
const PERMIT = 'https://pavedroads.dev/evidence/permit/v1', TYPE = 'application/vnd.in-toto+json', REPO = 'pavedroads/refunds'
type Key = { privateKey: KeyObject, publicKey: KeyObject }
const key = (): Key => generateKeyPairSync('ec', { namedCurve: 'P-256' })
const before_ = key(), today = key(), stranger = key(), pem = (one: Key) => one.publicKey.export({ type: 'spki', format: 'pem' }) as string
const cell = (app: string) => `dp-pavedroads-${app.slice(0, 13)}-production-${createHash('sha256').update(`dp-pavedroads-${app}-production`).digest('hex').slice(0, 8)}`

/** A permit as `security-guardrails/approval/statement.ts` makes it. */
const permit = (image: string, by: Key, says: object): string => {
  const said = JSON.stringify({ _type: 'https://in-toto.io/Statement/v1', subject: [{ name: 'refunds', digest: { sha256: image.slice(7) } }], predicateType: PERMIT, predicate: { app: 'refunds', environment: 'production', image, record: 'R-1042', approvedBy: 'sofia-marques', timestamp: '2026-12-25T05:00:00.000Z', ...says } })
  const sig = sign('sha256', Buffer.from(`DSSEv1 ${TYPE.length} ${TYPE} ${Buffer.byteLength(said)} ${said}`), by.privateKey).toString('base64')
  return JSON.stringify({ mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json', verificationMaterial: { publicKey: { hint: createHash('sha256').update(pem(by)).digest('hex').slice(0, 32) } }, dsseEnvelope: { payload: Buffer.from(said).toString('base64'), payloadType: TYPE, signatures: [{ sig }] } })
}

describe('which permit counts', { skip }, () => {
  const folder = mkdtempSync(join(tmpdir(), 'permit-'))
  let store: Fake
  const door = createServer((ask, answer) => {
    if (ask.url === '/v2/') return void answer.end('{}')
    request(store.url + ask.url, { method: ask.method!, headers: ask.headers }, from => { answer.writeHead(from.statusCode!, from.headers); from.pipe(answer) }).end()
  })
  before(async () => { store = await fakeRegistry(true); await new Promise<void>(done => door.listen(0, '127.0.0.1', done)) })
  after(async () => { door.closeAllConnections(); door.close(); await store.close(); rmSync(folder, { recursive: true }) })

  test('the one of our key, and what it says', async () => {
    const NOBODY = /nobody said yes to this image/, ANOTHER = /the permit names another app/, STARTS = /^$/, payments = { app: 'payments' }
    const cases: [string, [Key, object][], RegExp][] = [
      ['no permit', [], NOBODY],
      ['one from the key of today', [[today, {}]], STARTS],
      ['one from the key of before', [[before_, {}]], NOBODY],
      ['the same twice, the key of before first', [[before_, {}], [today, {}]], STARTS],
      ['the same twice, the key of today first', [[today, {}], [before_, {}]], STARTS],
      ['ours for another app', [[today, payments]], ANOTHER],
      ['ours for another app, and a stranger names this one', [[today, payments], [stranger, {}]], ANOTHER],
      ['a stranger names this one, and ours is for another app', [[stranger, {}], [today, payments]], ANOTHER],
    ]
    const at = `127.0.0.1:${(door.address() as AddressInfo).port}`, own = JSON.parse(text('rules/production.json')) as Values
    mkdirSync(join(folder, 'rules'))
    writeFileSync(join(folder, 'rules/rule.yaml'), render(text('rules/templates/sec-01-permit.yaml'), { ...own, ...security(text('rules/security/build-versions.yaml'), text('rules/security/blocked.yaml')), startImages: [], named: [] }, text('rules/trust/trusted_root.json'), pem(today)).replaceAll(own.store, at))
    const pods = []
    for (const [n, [, permits]] of cases.entries()) {
      const digest = store.image(REPO, { layers: [String(n)] }), { bytes } = await store.registry.document(REPO, digest)
      for (const [by, says] of permits) await attach(store.registry, REPO, { digest, size: bytes.length }, permit(digest, by, says), PERMIT)
      pods.push({ apiVersion: 'v1', kind: 'Pod', metadata: { name: `case-${n}`, namespace: cell('refunds') }, spec: { containers: [{ name: 'main', image: `${at}/${REPO}@${digest}` }] } })
    }
    writeFileSync(join(folder, 'pods.yaml'), pods.map(pod => JSON.stringify(pod)).join('\n---\n'))
    writeFileSync(join(folder, 'values.yaml'), JSON.stringify({ apiVersion: 'cli.kyverno.io/v1alpha1', kind: 'Value', metadata: { name: 'values' }, globalValues: { 'request.operation': 'CREATE' }, namespaceSelector: [{ name: cell('refunds'), labels: { 'kubernetes.io/metadata.name': cell('refunds') } }] }))
    const child = spawn('docker', ['run', '--rm', '--network', 'host', '--read-only', '--tmpfs', '/tmp', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '1g', '--user', `${process.getuid?.()}:${process.getgid?.()}`, '-e', 'HOME=/tmp', '-v', `${folder}:/here:ro`, JUDGE,
      'apply', '/here/rules', '--resource', '/here/pods.yaml', '--registry', '--values-file', '/here/values.yaml', '--policy-report', '--output-format', 'json'])
    let said = '', wrong = ''; child.stdout.on('data', data => { said += data }); child.stderr.on('data', data => { wrong += data })
    await new Promise(done => child.on('close', done))
    assert.ok(said.includes('{'), `the judge gave no report: ${said}${wrong}`)
    const results = JSON.parse(said.slice(said.indexOf('{'), said.lastIndexOf('}') + 1)).results as { result: string, message: string, resources: { name: string }[] }[]
    const answers = cases.map(([what], n) => { const mine = results.filter(one => one.resources[0]!.name === `case-${n}`); assert.equal(mine.length, 1, `${what} was judged ${mine.length} times`); return mine[0]!.result === 'pass' ? '' : mine[0]!.message })
    assert.deepEqual(cases.map(([what, , expected], n) => expected.test(answers[n]!) ? what : `${what}: ${answers[n] || 'starts'}`), cases.map(([what]) => what))
  })
})
