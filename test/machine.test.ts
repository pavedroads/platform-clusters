// machine/: the two virtual machines and the walls around them, as far as a file can show it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { read } from '../check-sizes.ts'
import { text } from './files.ts'
import { parse } from 'yaml'

const compose = parse(text('machine/compose.yaml'), { merge: true }) as { services: Record<string, any> }

test('the machine of the clusters has the memory that sizes.list shares out', () => {
  assert.equal(Number(compose.services.clusters.environment.MEMORY), read(text('sizes.list')).limit)
})

test('Quiet memory is kept compressed before anything of ours starts, and never on a disk', () => {
  const machine = parse(text('machine/config/clusters.template.yaml')) as { write_files: { path: string, content: string }[], runcmd: string[] }, file = (path: string) => machine.write_files.find(one => one.path === path)!.content
  const unit = file('/etc/systemd/system/quiet-memory.service'), starts = [...unit.matchAll(/^ExecStart=(.*)$/gm)].map(([, line]) => line!)
  assert.match(unit, /^Before=docker\.service$/m)
  assert.match(unit, /^Type=oneshot\nRemainAfterExit=yes\nRestart=on-failure\nRestartSec=2$/m, 'the system looks at the new device in the same moment, and then the first try fails')
  assert.match(text('check'), /'\^\/dev\/zram0 '/, 'and ./check sees it when it does not run, also on a machine from before')
  assert.deepEqual(starts.map(line => line.split(' ')[0]), ['/usr/sbin/modprobe', '/usr/sbin/zramctl', '/usr/sbin/mkswap', '/usr/sbin/swapon'])
  for (const line of starts.slice(1)) assert.match(line, / \/dev\/zram0$/, 'zram lies in memory. Any other place would write what programs hold, also a secret, onto a disk')
  assert.match(file('/etc/sysctl.d/60-clusters.conf'), /^vm\.swappiness = 100\nvm\.page-cluster = 0$/m)
  assert.ok(machine.runcmd.indexOf('systemctl enable --now quiet-memory') < machine.runcmd.findIndex(line => line.includes('docker')), 'at the first start too')
})

test('One door, on the computer itself: no port is open to another computer', () => {
  const ports = Object.values(compose.services).flatMap(one => one.ports ?? []) as string[]
  assert.ok(ports.length > 0)
  for (const port of ports) assert.match(port, /^(127\.0\.0\.1|\[::1\]):/)
})

test('no container of ours has more rights than it needs, or sees a file of the computer that it could change', () => {
  for (const [name, one] of Object.entries(compose.services)) {
    assert.notEqual(one.privileged, true, name)
    assert.deepEqual(one.cap_drop, ['ALL'], name)
    assert.equal(one.read_only, true, name)
    assert.ok((one.security_opt ?? []).includes('no-new-privileges:true'), name)
    for (const volume of (one.volumes ?? []) as string[]) if (/^[./~$]/.test(volume)) assert.match(volume, /:ro$/, `${name}: ${volume}`)
  }
})

test('"machine up" a second time starts nothing again: no two containers build an image of the same name', () => {
  // Compose writes the name of the container into the image. On 25 December 2026 three containers built one name, and each "machine up" was a restart of both machines, by chance.
  const names = Object.entries(compose.services).filter(([, one]) => one.build).map(([name, one]) => one.image ?? `pavedroads-${name}`) as string[]
  assert.ok(names.length > 1)
  assert.deepEqual(names, [...new Set(names)])
})

test('both looks at the door know its own refusal from an answer behind it, and ask as a browser does', () => {
  const refusal = /return status 421 content-type text\/plain string "([^"]+)"/.exec(text('machine/door.cfg'))![1]
  for (const file of ['machine/check', 'machine/check-inside']) {
    const asks = text(file).split('\n').find(line => line.startsWith('asks()'))!
    assert.ok(asks.includes(`"${refusal}"*`), `${file} waits for the words of the door`)
    assert.ok(asks.includes('.pavedroads.localhost:7080"'), `${file} names the port, as every browser does`)
    assert.doesNotMatch(text(file), /== 421|\|421\)/, `${file}: a page behind the door says 421 too`)
  }
})
