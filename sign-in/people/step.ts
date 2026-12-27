// One comparison: what company-org says against what the sign-in has. Whoever is on the list `people-out` is shut before that, and nothing here opens them.
import type { Keycloak } from './keycloak.ts'
import { linesFor } from './list.ts'
import { onlyANumber, type Person, type Said, tooMany } from './org.ts'

const whoIs = (one: { name: string, number?: string }): string => one.number ?? one.name

/** Shuts every account that is on the list. One that can't be shut now does not hold up the others: `failed` says why, for each line that means it. */
export async function keepOut(out: Map<string, string>, keycloak: Keycloak): Promise<{ done: string[], failed: Map<string, string> }> {
  const done: string[] = [], failed = new Map<string, string>()
  for (const u of (await keycloak.everybody()).values()) {
    const lines = linesFor(u).filter(line => out.has(line))
    try { if (lines.length && await keycloak.shut(u)) done.push(`${u.name} is out: ${out.get(lines[0])}`) } catch (error) { for (const line of lines) failed.set(line, `${u.name} is not shut yet: ${(error as Error).message}`) }
  }
  return { done, failed }
}

/** Returns what was done, in plain lines, and why somebody is not in. `keptOut` says what the list has about somebody, and `opens` says that their account is about to open. */
export async function bringInStep(said: Said, keycloak: Keycloak, agreed: string, keptOut: (p: Person, opens: boolean) => Promise<string | undefined>): Promise<{ done: string[], why: Map<string, string> }> {
  const now = await keycloak.everybody()
  if (!said.accounts && [...now.values()].some(u => u.number)) throw new Error('accounts.yaml is empty, but real accounts are signed up. Nothing was changed')
  const stays = (groups: string[]) => groups.some(g => said.waiting.some(t => g === t || g.startsWith(`${t}-`)))
  const open = [...now.values()].filter(u => u.enabled && u.groups.includes('everyone'))
  const held = tooMany(
    new Map(open.filter(u => !stays(u.groups)).map(u => [u.name, u.groups])),
    new Map([...said.people.values()].filter(p => !p.away).map(p => [p.name, p.groups])),
  )
  const hold = held.length > 0 && held.join() !== agreed
  const done: string[] = [], why = new Map<string, string>(), left = new Set<string>()
  if (hold) done.push(`HELD, too many would go. One of Security has to agree to exactly: ${held.join()}`)

  // Whoever was a guest does not become one of us because a line went away. It takes a team, or a new line as a guest. The number says who it was, also when they get a new name on that day.
  const OVER = 'their time as a guest is over', were = new Set([...now.values()].flatMap(u => u.wasGuest?.length === 0 ? [u.name] : [...u.wasGuest ?? [], ...(u.number && u.groups.includes('guests') ? [u.number] : [])]))
  const wasGuest = (p: Person) => onlyANumber(p) && (were.has(p.number!) || were.has(p.name)), goesOn = new Set([...said.people.values()].filter(p => !onlyANumber(p)).map(whoIs))
  for (const u of now.values()) {
    const p = said.people.get(u.name), guest = u.groups.includes('guests'), other = p?.number !== u.number, over = guest && !goesOn.has(whoIs(u))
    const waits = stays(u.groups) ? 'the file of their team can\'t be read' : hold && held.includes(u.name) ? 'too many would go at once, and nobody from Security has agreed yet' : undefined
    if (waits) for (const one of p ? [p, u] : [u]) why.set(whoIs(one), waits)
    else if (!p || (guest && (other || onlyANumber(p)))) {
      if (u.enabled || u.number) { now.set(u.name, await keycloak.gone(u, over)); done.push(`${u.name} is out: ${over ? OVER : 'no line any more'}`) }
      if (!p || other) continue
      why.set(whoIs(p), OVER)
    } else continue
    left.add(u.name)
  }
  for (const p of said.people.values()) if (!left.has(p.name)) {
    const u = now.get(p.name)
    const shut = p.away ? 'their line says that they are away' : wasGuest(p) ? OVER : await keptOut(p, !u?.enabled || u.number !== p.number)
    if (shut) why.set(whoIs(p), shut)
    if (!u) { await keycloak.add(p, !shut); done.push(`${p.name} is new${shut && !p.away ? `, and not in: ${shut}` : ''}`) }
    else if (await keycloak.mend(p, u, !shut)) done.push(`${p.name} is ${shut && u.enabled ? `out: ${shut}` : 'put right'}`)
  }
  return { done, why }
}
