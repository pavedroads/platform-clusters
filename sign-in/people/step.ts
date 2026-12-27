// One comparison: what company-org says against what the sign-in has. Returns what was done, in plain lines.
import { comesIn, outByNumber, stronger, WAS_GUEST, type Keycloak } from './keycloak.ts'
import { onlyANumber, tooMany, type Said } from './org.ts'

export async function bringInStep(said: Said, keycloak: Keycloak, agreed: string): Promise<string[]> {
  const now = await keycloak.everybody()
  if (!said.accounts && [...now.values()].some(u => u.number)) throw new Error('accounts.yaml is empty, but real accounts are signed up. Nothing was changed')
  const stays = (groups: string[]) => groups.some(g => said.waiting.some(t => g === t || g.startsWith(`${t}-`)))
  const open = [...now.values()].filter(u => u.enabled && u.groups.includes('everyone'))
  const held = tooMany(
    new Map(open.filter(u => !stays(u.groups)).map(u => [u.name, u.groups])),
    new Map([...said.people.values()].filter(p => !p.away).map(p => [p.name, p.groups])),
  )
  const hold = held.length > 0 && held.join() !== agreed
  const done: string[] = [], out = outByNumber(now.values()), keepsOut = (number?: string) => number ? out.get(number) : undefined
  if (hold) done.push(`HELD, too many would go. One of Security has to agree to exactly: ${held.join()}`)

  for (const u of now.values()) {
    if (stays(u.groups) || (hold && held.includes(u.name))) continue
    const p = said.people.get(u.name), guest = u.groups.includes('guests')
    if (!p || (guest && onlyANumber(p))) {
      if (u.enabled || u.number) { await keycloak.out(u, guest ? WAS_GUEST : undefined); done.push(`${u.name} is out: ${guest ? 'their time as a guest is over' : 'no line any more'}`) }
    } else if (await keycloak.mend(p, { ...u, putOut: stronger(u.putOut, keepsOut(p.number)) })) done.push(`${u.name} is put right`)
  }
  for (const p of said.people.values()) if (!now.has(p.name)) {
    const putOut = keepsOut(p.number)
    await keycloak.add(p, putOut); done.push(`${p.name} is new${comesIn(p, putOut) || p.away ? '' : ', and stays out: the same account was put out under another name'}`)
  }
  return done
}
