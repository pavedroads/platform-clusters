// The link from the platform into the other two clusters: whoever holds the platform can bring apps there, and reads nothing that is secret.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { files, objects, text } from './files.ts'

const AGENT = 'cluster-agent-dataplane'
const all = files.filter(file => /^link\/.*\.yaml$/.test(file.path) && !/^link\/values-/.test(file.path)).flatMap(objects)
const roles = all.filter(one => /RoleBinding$/.test(one.kind) && one.subjects.some((who: any) => who.name === AGENT)).map(one => all.find(role => role.kind === one.roleRef.kind && role.metadata.name === one.roleRef.name))
const may = (verb: string, group: string, resource: string) => roles.some(role => role.rules.some((rule: any) =>
  [verb, '*'].some(it => rule.verbs.includes(it)) && [group, '*'].some(it => rule.apiGroups.includes(it)) && [resource, '*', `*/${resource.split('/')[1]}`].some(it => rule.resources.includes(it))))

test('the link has our own role, and not the wide one that the engine comes with', () => {
  assert.match(text('settings.env'), /^NARROW_LINK=yes\b/m)
  assert.equal(objects(files.find(file => file.path === 'link/values-narrow.yaml')!)[0].clusterAgent.rbac.create, false)
  assert.ok(roles.length >= 2 && roles.every(Boolean))
})

test('it reads no secret and no line of a log, opens no shell, starts nothing without a release, and gives no right', () => {
  for (const verb of ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete']) {
    for (const what of ['secrets', 'pods/log', 'pods/exec', 'pods/attach', 'pods/portforward', 'pods/proxy', 'pods/ephemeralcontainers', 'services/proxy', 'nodes/proxy', 'serviceaccounts/token']) assert.ok(!may(verb, '', what), `${verb} ${what}`)
    if (!['get', 'list', 'watch'].includes(verb)) {
      assert.ok(!may(verb, '', 'pods'), `${verb} pods`)
      for (const what of ['roles', 'rolebindings', 'clusterroles', 'clusterrolebindings']) assert.ok(!may(verb, 'rbac.authorization.k8s.io', what), `${verb} ${what}`)
      for (const what of ['validatingadmissionpolicies', 'validatingadmissionpolicybindings']) assert.ok(!may(verb, 'admissionregistration.k8s.io', what), `${verb} ${what}`)
    }
  }
  for (const { rules } of roles) for (const { verbs } of rules) for (const verb of ['*', 'escalate', 'bind', 'impersonate']) assert.ok(!verbs.includes(verb), verb)
})

test('./check asks the running clusters for the right things: "can-i get pods/log" would ask for a pod with the name "log", and say yes', () => {
  const asked = [...text('check').matchAll(/for what in (.*?); do/g)].flatMap(hit => [...hit[1]!.matchAll(/"([^"]+)"/g)].map(it => it[1]!))
  assert.ok(asked.length > 5)
  for (const what of asked) assert.ok(!what.includes('/'), what)
})

test('in production it ends programs, and never data: no room of an app, no database, no copy, no volume', () => {
  const file = files.find(file => file.path === 'link/data-stays.yaml')!, [rule, binding] = objects(file)
  const kept = rule.spec.matchConstraints.resourceRules.filter((it: any) => it.operations.includes('DELETE')).flatMap((it: any) => it.resources.map((what: string) => `${it.apiGroups[0]}/${what}`))
  const data = ['/namespaces', '/persistentvolumeclaims', 'postgresql.cnpg.io/clusters', 'postgresql.cnpg.io/backups', 'postgresql.cnpg.io/scheduledbackups', 'barmancloud.cnpg.io/objectstores']
  for (const what of data) { const [group, name] = what.split('/') as [string, string]; assert.ok(may('delete', group, name), `${what}: the role does not even allow it, so it can leave this list`); assert.ok(kept.includes(what), what) }
  assert.deepEqual(binding.spec.validationActions, ['Deny'])
  assert.match(text('steps/planes.sh'), /= production \]; then .*link\/data-stays\.yaml/)
})

test('and still brings an app', () => {
  for (const [group, what] of [['', 'namespaces'], ['apps', 'deployments'], ['batch', 'cronjobs'], ['external-secrets.io', 'externalsecrets'], ['cilium.io', 'ciliumnetworkpolicies'], ['postgresql.cnpg.io', 'clusters']] as const) assert.ok(may('patch', group, what), what)
})

test('a change over the link stands in our lines once, and a refusal once for each program that it passed. What was only read stands nowhere, and neither does the question which secrets there are', () => {
  const conf = ['openriti/fluent-bit-data-plane.yaml', 'openriti/fluent-bit-platform.yaml'].map(path => objects(files.find(file => file.path === path)!)[0].data['fluent-bit.conf'] as string)
  const filters = conf.flatMap(one => one.split(/^(?=\[)/m)).filter(part => /^\s+Name\s+grep$/m.test(part))
    .map(part => ({ of: part.match(/^\s+Match\s+kube\.var\.log\.containers\.(\S+)\*$/m)![1]!, drops: [...part.matchAll(/^\s+Exclude\s+log (.+)$/gm)].map(hit => new RegExp(hit[1]!)) }))
  assert.deepEqual(filters.map(one => one.of), ['link-filter-', 'cluster-agent-dataplane-', 'cluster-gateway-'], 'no app and no other program loses a line')
  for (const one of conf) assert.ok(one.indexOf('grep') < one.indexOf('kubernetes'), 'nobody asks Kubernetes about a line that goes nowhere')
  const stays = (program: string, line: string) => !filters.find(one => program.startsWith(one.of))!.drops.some(drop => drop.test(line))
  const call = (verb: string, code: number, server = 'kubernetes/api') => `10.42.0.14:55492 [28/Dec/2026:17:36:46.174] agent~ ${server} 0/0/0/1/1 ${code} 436 - - ---- 1/1/0/0/0 0/0 "${verb} https://link-filter.openriti-data-plane.svc:8443/apis/apps/v1/deployments HTTP/1.1"`
  const said = (msg: string, more: object) => JSON.stringify({ time: '2026-12-28T17:36:46.183Z', level: 'INFO', msg, component: 'router', ...more })
  for (const verb of ['PATCH', 'POST', 'PUT', 'DELETE']) assert.ok(stays('link-filter-1', call(verb, 200)), verb)
  for (const code of [400, 401, 403, 409, 429, 500, 503]) assert.ok(stays('link-filter-1', call('GET', code)), `a question that got ${code}`)
  assert.ok(stays('link-filter-1', '10.42.0.148:37398 [28/Dec/2026:17:36:46.538] agent/1: Connection closed during SSL handshake'))
  assert.ok(!stays('link-filter-1', call('GET', 200)) && !stays('link-filter-1', call('GET', 404, 'agent/<NOSRV>').replace('----', 'LR--')))      // the second one is the question for all secrets, which the filter answers itself
  for (const [program, ends, begins] of [['cluster-agent-dataplane-1', 'agent request completed', ['received HTTP tunnel request', 'agent routing request to backend']], ['cluster-gateway-1', 'HTTP proxy request completed', ['HTTP proxy request received']]] as const) {
    for (const msg of begins) assert.ok(!stays(program, said(msg, { method: 'PATCH', path: '/apis/apps/v1/deployments' })), msg)
    for (const [code, kept] of [[200, false], [201, false], [404, false], [403, true], [409, true], [500, true], [2000, true]] as const) assert.equal(stays(program, said(ends, { statusCode: code, bodySize: 173 })), kept, `${ends} ${code}`)
    for (const msg of ['connected to control plane', 'connection lost, reconnecting', 'backend request failed']) assert.ok(stays(program, said(msg, {})), msg)
  }
})

test('the collector of lines starts again when its settings changed: it reads them only then', () => {
  for (const [step, file] of [['steps/signals.sh', 'openriti/fluent-bit-platform.yaml'], ['steps/collect.sh', 'openriti/fluent-bit-data-plane.yaml']] as const) assert.ok(text(step).includes(`--set-string "$(settings_of ${file})"`), step)
  assert.match(text('lib.sh'), /^settings_of\(\) \{ printf 'fluent-bit\.podAnnotations\.settings=%s' "\$\(sha256sum < "\$1" \| cut -c1-16\)"; \}$/m)
})
