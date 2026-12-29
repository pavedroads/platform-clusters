// Whose image is it, and may it start here? Kyverno's own command answers, in the version of the clusters, with our rule as it stands.
// Two things are played: GitHub as a signer (test/github.ts), and our store, both with nothing but what this computer has.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import * as words from '@pavedroads/company-specs/words'
import { render, security, type Values } from '../rules/render.ts'
import { type Fake, fakeRegistry } from '../stores/filler/test/fake-registry.ts'
import { text } from './files.ts'
import { attach, github, signerOf, type Run, type Said } from './github.ts'
import { NAMES } from './names.ts'

/** Of the makers of Kyverno, signed by their release of this version. It goes along with the Kyverno in stores/images.list. */
const JUDGE = 'ghcr.io/kyverno/kyverno-cli:v1.20.1-rc.2@sha256:079d8c1588bf05a9e3e39f21534c2d201b2c7ba4126d8041d5e4d2d9e4d2d7b6'
const skip = spawnSync('docker', ['version'], { encoding: 'utf8' }).status !== 0 && 'Docker is not on this computer'

/** Our apps, each with its repository. */
const ours = { payments: 'product-api-payments', refunds: 'product-api-refunds', payouts: 'product-api-payouts', ledger: 'product-api-ledger', 'merchant-app': 'product-web-merchant-app', 'practice-letters': 'product-api-practice-letters' }
const { appOf, appRepository, componentTypes } = words
/** The app that lives in a repository of this name. The words take the name of an app too, and no repository is called that. */
const livesIn = (name: string) => { const app = appOf(name); return app === name ? undefined : app }
const LONG = 'pre-production-of-us'      // no environment of ours is so long that its name is cut, but the engine would cut it
const places = { nonprod: ['development', 'staging', LONG], production: ['production'] }
/** The place of an app in an environment, the way the engine names it. */
const cell = (app: string, environment: string) => `dp-pavedroads-${app.slice(0, 13)}-${environment.slice(0, 12)}-${createHash('sha256').update(`dp-pavedroads-${app}-${environment}`).digest('hex').slice(0, 8)}`
const preview = (app: string, number: number) => cell(`${app}-pr-${number}`, 'preview')
const from = (repository: string, more: Partial<Run> = {}): Run => ({ repository: `pavedroads/${repository}`, ...more })
/** A second image in the same pod. */
type Beside = { run: Run, as: 'containers' | 'initContainers' }
const pull = (number: number): Partial<Run> => ({ ref: `refs/pull/${number}/merge`, trigger: 'pull_request' })

const security_ = security(text('rules/security/build-versions.yaml'), text('rules/security/blocked.yaml')), version = security_.appVersions.at(-1)!
const ANOTHER = /belongs to another app, another branch or another pull request/, NO_RECORD = /no build record of ours/

describe('whose image is it', { skip }, () => {
  const folder = mkdtempSync(join(tmpdir(), 'whose-image-')), signer = github(version)
  let store: Fake, number = 0
  /** Go's registry client asks first whether anybody is there. The played store has no answer to that. */
  const door = createServer((ask, answer) => {
    if (ask.url === '/v2/') return void answer.end('{}')
    request(store.url + ask.url, { method: ask.method!, headers: ask.headers }, from => { answer.writeHead(from.statusCode!, from.headers); from.pipe(answer) }).end()
  })
  before(async () => { store = await fakeRegistry(true); await new Promise<void>(done => door.listen(0, '127.0.0.1', done)) })
  after(async () => { door.closeAllConnections(); door.close(); await store.close(); rmSync(folder, { recursive: true }) })

  /** Would these start? One answer for each: nothing when it starts, or why it does not. */
  const judge = async (cluster: 'nonprod' | 'production', cases: [Run | undefined, string, Beside?][], { rule = 'sec-01-apps', repo = 'pavedroads/any', said: other }: { rule?: string, repo?: string, said?: Said } = {}): Promise<string[]> => {
    const at = `127.0.0.1:${(door.address() as AddressInfo).port}`, here = join(folder, String(number++)), own = JSON.parse(text(`rules/${cluster}.json`)) as Values
    mkdirSync(join(here, 'rules'), { recursive: true })
    // The rule word for word. Only whom it trusts and where our store stands are exchanged, and one long environment is added.
    writeFileSync(join(here, 'rules/rule.yaml'), render(text(`rules/templates/${rule}.yaml`), { ...own, ...security_, environments: places[cluster], startImages: [], named: [] }, signer.root, text('rules/trust/permit.pub')).replaceAll(own.store, at))
    const made = async (run: Run | undefined, layer: string): Promise<string> => {
      const digest = store.image(repo, { layers: [layer] }), { bytes } = await store.registry.document(repo, digest)
      if (run) await attach(store.registry, repo, { digest, size: bytes.length }, signer.record(digest, run, other), other?.type)
      return `${at}/${repo}@${digest}`
    }
    const pods = await Promise.all(cases.map(async ([run, namespace, beside], n) => {
      const main = { name: 'main', image: await made(run, `${number} ${n}`) }, second = beside && { name: 'second', image: await made(beside.run, `${number} ${n} beside`) }
      const spec = second && beside.as === 'initContainers' ? { initContainers: [second], containers: [main] } : { containers: second ? [main, second] : [main] }
      return { apiVersion: 'v1', kind: 'Pod', metadata: { name: `case-${n}`, namespace }, spec }
    }))
    writeFileSync(join(here, 'pods.yaml'), pods.map(pod => JSON.stringify(pod)).join('\n---\n'))
    const spaces = [...new Set(cases.map(([, namespace]) => namespace))].map(name => ({ name, labels: { 'kubernetes.io/metadata.name': name } }))
    writeFileSync(join(here, 'values.yaml'), JSON.stringify({ apiVersion: 'cli.kyverno.io/v1alpha1', kind: 'Value', metadata: { name: 'values' }, globalValues: { 'request.operation': 'CREATE' }, namespaceSelector: spaces }))
    const child = spawn('docker', ['run', '--rm', '--network', 'host', '--read-only', '--tmpfs', '/tmp', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '1g', '--user', `${process.getuid?.()}:${process.getgid?.()}`, '-e', 'HOME=/tmp', '-v', `${here}:/here:ro`, JUDGE,
      'apply', '/here/rules', '--resource', '/here/pods.yaml', '--registry', '--values-file', '/here/values.yaml', '--policy-report', '--output-format', 'json'])
    let said = '', wrong = ''; child.stdout.on('data', data => { said += data }); child.stderr.on('data', data => { wrong += data })
    await new Promise(done => child.on('close', done))
    assert.ok(said.includes('{'), `the judge gave no report: ${said}${wrong}`)
    const results = JSON.parse(said.slice(said.indexOf('{'), said.lastIndexOf('}') + 1)).results as { result: string, message: string, resources: { name: string }[] }[]
    return cases.map((_, n) => {
      const mine = results.filter(one => one.resources[0]!.name === `case-${n}`)
      assert.equal(mine.length, 1, `case ${n} was judged ${mine.length} times`)
      return mine[0]!.result === 'pass' ? '' : mine[0]!.message
    })
  }
  const allStart = async (cluster: 'nonprod' | 'production', cases: [Run, string][]) => assert.deepEqual((await judge(cluster, cases)).map((why, n) => why && `${cases[n]![0].repository} in ${cases[n]![1]}: ${why}`).filter(Boolean), [])
  const noneStarts = async (cluster: 'nonprod' | 'production', why: RegExp, cases: [Run | undefined, string, Beside?][]) => (await judge(cluster, cases)).forEach((said, n) => assert.match(said, why, `${JSON.stringify(cases[n]![0])} in ${cases[n]![1]}`))

  test('the judge has the version of the clusters', () => assert.equal(/:(v[^@]+)@/.exec(JUDGE)![1], /\/kyverno\/kyverno:(\S+)/.exec(text('stores/images.list'))![1]))

  test('A new version of payments', async () => {
    for (const cluster of ['nonprod', 'production'] as const) await allStart(cluster, Object.entries(ours).flatMap(([app, repository]) => places[cluster].map(environment => [from(repository), cell(app, environment)] as [Run, string])))
    // Whatever the type, and also when a name is as long as it may be, or is cut in the name of its place.
    const names = ['loyalty', 'practice-lettuce', 'api-payments', 'x'.repeat(words.longestName), 'a'.repeat(13), 'a'.repeat(14)]
    await allStart('nonprod', names.flatMap(app => componentTypes.map(type => [from(appRepository(type, app)), cell(app, type === 'web' ? LONG : 'staging')] as [Run, string])))
  })

  test('Pushed by hand, or a neighbour\'s', async () => {
    const refunds = cell('refunds', 'staging')
    await noneStarts('nonprod', NO_RECORD, [[undefined, refunds]])
    await noneStarts('nonprod', ANOTHER, [...componentTypes.map(type => appRepository(type, 'practice-owen')), ...Object.values(ours).filter(name => name !== ours.refunds)].map(repository => [from(repository), refunds]))
    await noneStarts('production', ANOTHER, [...componentTypes.map(type => appRepository(type, 'practice-owen')), ours.payments].map(repository => [from(repository), cell('refunds', 'production')]))
    // A good image of refunds lets no other one in beside it, whether that runs with it or before it.
    await noneStarts('nonprod', ANOTHER, (['containers', 'initContainers'] as const).map(as => [from(ours.refunds), refunds, { run: from(ours.payments), as }]))
    // The same first 13 letters, so only the end of the place's name tells the two apart.
    await noneStarts('nonprod', ANOTHER, [[from('product-api-practice-lettuce'), cell('practice-letters', 'staging')], [from('product-api-practice-letters'), cell('practice-lettuce', 'staging')]])
  })

  test('A name that only looks like one', async () => {
    const strange = [...NAMES.flatMap(([name, app]) => app ? [] : [name]), ...[...words.tools, ...words.plain, ...words.ourThings, ...words.programs, ...words.takenWords].map(name => appRepository('api', name))]
    // Each one in the place of payments, in the one that its whole name would have, and in the one of whatever follows the second hyphen.
    const cases = strange.flatMap(name => ['payments', name, name.split('-').slice(2).join('-')].filter(app => /^[\w.-]+$/.test(app)).map(app => [from(name), cell(app, 'staging')] as [Run, string]))
    await noneStarts('nonprod', ANOTHER, cases)
  })

  test('One list of names: this rule says of each one what a person wrote down, and so do the shared words for the name of a repository', async () => {
    assert.deepEqual(NAMES.map(([name]) => [name, livesIn(name)]), NAMES)
    const apps = NAMES.filter((one): one is [string, string] => one[1] !== undefined)
    await allStart('nonprod', apps.map(([name, app]) => [from(name), cell(app, 'staging')]))
    await noneStarts('nonprod', ANOTHER, apps.filter(([, app]) => app !== 'payments').map(([name]) => [from(name), cell('payments', 'staging')]))
  })

  test('the rule and the shared words name the same app', async () => {
    const parts = ['payments', 'merchant-app', 'app', 'apps', 'api', 'web-shop', 'k3s', 'k3s-1', 'team', 'teams', 'team-x', 'company-x', 'platform-x', 'security-x', 'companies', 'door', 'doors', 'a', 'a-1', '1-a', 'a--b', 'pave', 'paved', 'x'.repeat(20), 'x'.repeat(21), `${'x'.repeat(18)}-y`, `${'x'.repeat(19)}-y`]
    const names = ['product', 'team', 'api', 'app', 'product-api', 'product-web', 'product-worker', 'product-job', 'product-custom', 'product-service', 'product-product', 'product-app', 'app-api', 'app-web', 'app-product'].flatMap(front => parts.map(part => `${front}-${part}`))
    const answers = await judge('nonprod', names.map(name => [from(name), cell(name.replace(/^(product|app)-[a-z]+-/, ''), 'staging')]))
    assert.deepEqual(names.filter((_, n) => answers[n] === ''), names.filter(livesIn))
  })

  test('A preview has its own place', async () => {
    const pulled = from(ours.refunds, pull(41))
    // Also for an app whose name is long. And an app that is called like a preview is an app like any other.
    await allStart('nonprod', [[pulled, preview('refunds', 41)], [from('product-api-practice-letters', pull(7)), preview('practice-letters', 7)], [from('product-api-refunds-pr-41'), cell('refunds-pr-41', 'staging')]])
    await noneStarts('nonprod', ANOTHER, [[pulled, preview('refunds', 42)], [pulled, preview('payouts', 41)], [pulled, preview(`${ours.refunds}x`, 41)]])
    await noneStarts('nonprod', NO_RECORD, [[pulled, cell('refunds', 'staging')], [pulled, cell('refunds', 'development')], [from(ours.refunds), preview('refunds', 41)], [from('product-api-refunds-pr-41'), preview('refunds', 41)]])
    await noneStarts('production', NO_RECORD, [[pulled, cell('refunds', 'production')], [pulled, preview('refunds', 41)]])
  })

  test('Every version of the shared build that Security counts, and no other one', async () => {
    const by = (version: string, home?: string): [Run, string] => [from('product-api-payments', { signer: signerOf(version, home) }), cell('payments', 'staging')]
    await allStart('nonprod', security_.appVersions.map(version => by(version)))
    await noneStarts('nonprod', NO_RECORD, [by('v1.2.0'), ...security_.appVersions.map(version => by(version, 'platform-images'))])
  })

  test('Our copy of what somebody else built', async () => {
    const copy = { rule: 'sec-01-copies', repo: 'pavedroads/images/nats', said: { type: 'https://pavedroads.dev/evidence/copy/v1', predicate: { name: 'nats', use: 'as-is' } } }
    const by = (home: string, ref = 'refs/heads/main', file = 'copy'): [Run, string] => [from(home, { ref, signer: `https://github.com/pavedroads/${home}/.github/workflows/${file}.yml@${ref}` }), cell('payments', 'staging')]
    assert.deepEqual(await judge('nonprod', [by('platform-images')], copy), [''])
    for (const why of await judge('nonprod', [by('platform-images'.replace('platform-', '')), by('platform-images', 'refs/heads/other'), by('platform-images', undefined, 'ci'), by('platform-clusters')], copy)) assert.match(why, /this is not our copy/)
    for (const why of await judge('nonprod', [by('platform-images')], { ...copy, said: { ...copy.said, predicate: { name: 'nats', use: 'base' } } })) assert.match(why, /does not run by itself/)
  })

  test('Another branch, another owner, another build', async () => {
    const here = cell('payments', 'staging'), mine = 'product-api-payments'
    await noneStarts('nonprod', NO_RECORD, [
      [from(mine, { ref: 'refs/heads/other' }), here], [from(mine, { ref: 'refs/tags/v1.0.0' }), here], [from(mine, { trigger: 'workflow_dispatch' }), here], [from(mine, { runner: 'self-hosted' }), here],
      [from(mine, { owner: '68448710' }), here], [{ repository: 'pavedroadz/product-api-payments', owner: '68448710' }, here],
      [from(mine, { signer: `https://github.com/pavedroads/${mine}/.github/workflows/app.yml@refs/tags/${version}` }), here], [from(mine, { signer: signerOf('v0.0.1') }), here], [from(mine, { signer: signerOf('main').replace('/tags/', '/heads/') }), here],
      [from(mine, { signer: signerOf(version, undefined, 'tool.yml') }), here]])
    // The certificate is right, and the text of the record says something else. The other owner's name is as long as ours.
    await noneStarts('nonprod', ANOTHER, [[from(mine, { says: { ref: 'refs/heads/other' } }), here], [from(mine, { says: { repository: 'pavedroads/product-api-refunds' } }), here], [from(mine, { says: { repository: 'pavedroadz/product-api-payments' } }), here]])
  })
})
