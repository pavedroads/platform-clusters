// What the program does, one thing after the other: a look each half minute, and a list of the approval service as soon as it comes.
import { setTimeout as later } from 'node:timers/promises'
import { createLocalJWKSet, type JSONWebKeySet, jwtVerify } from 'jose'
import { parse } from 'yaml'
import type { Keycloak } from './keycloak.ts'
import { APPROVAL, idle, type OutList, whoIs } from './list.ts'
import type { Said } from './org.ts'
import { bringInStep, keepOut } from './step.ts'

/** `org`: main of company-org. `signers`: the public keys of the approval service, read for each paper, so a new one counts without a restart. */
type Parts = { keycloak: Keycloak, list: OutList, org: { head: () => Promise<string>, said: (head: string) => Promise<Said> }, agreed: () => string, signers: () => JSONWebKeySet, say: (level: string, text: string) => void }
class Older extends Error {}
const TEN_MINUTES = 600_000
const AGAIN = `Did the approval service come back from an older copy of its memory? Compare its page with people-out first. Then write "serial": 0 into ${APPROVAL} by hand, and its next list counts`

export class People {
  readonly state = { commit: '', looked: 0, compared: 0, problems: [] as string[] }
  readonly #o: Parts
  #running: Promise<unknown> = Promise.resolve()
  #shut = { version: '', at: 0 }       // everybody on this version of the list was shut then
  constructor(parts: Parts) { this.#o = parts }

  #oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#running.then(work, work)
    this.#running = next.catch(() => {})
    return next
  }

  /** The list comes first. It counts by itself, also while GitHub is silent, and where a comparison would leave an account alone. */
  async #guard() {
    const { keycloak, list, say } = this.#o, { version, out } = await list.read().catch(error => { throw new Error(`Nobody can tell who is out, so nobody new comes in. ${error.message}`) })
    if (version === this.#shut.version && Date.now() - this.#shut.at < TEN_MINUTES) return
    const { done, failed } = await keepOut(out, keycloak)
    for (const line of done) say('warn', line)
    if (failed.length) throw new Error(failed.join('. '))
    if (version !== this.#shut.version) this.state.compared = 0      // whoever is no longer on it comes in with the next comparison
    this.#shut = { version, at: Date.now() }
  }
  #keptOut = async (who: string): Promise<string | undefined> => {
    try { const { out, old } = await this.#o.list.read(), word = out.get(who); return word ? `they are on the list of those who are out: ${word}` : old } catch { return 'nobody can tell who is out' }
  }

  /** Did main of company-org or the list move? Then all of it is compared, and every ten minutes too. */
  async #compare(atOnce = false): Promise<Map<string, string> | undefined> {
    const { keycloak, list, org, agreed, say } = this.#o, { state } = this, head = await org.head()
    state.looked = Date.now()
    if (!atOnce && head === state.commit && Date.now() - state.compared < TEN_MINUTES) return undefined
    const said = await org.said(head), { done, why } = await bringInStep(said, keycloak, agreed(), this.#keptOut), problems = [...said.problems, ...await list.read().then(all => idle(all, said), () => [])]
    for (const line of problems) say('warn', line)
    for (const line of done) say(line.startsWith('HELD') ? 'error' : 'info', line)
    Object.assign(state, { commit: head, compared: Date.now(), problems: [...problems, ...done.filter(d => d.startsWith('HELD'))] })
    if (done.length) await this.#guard()      // by hand is a program of its own, and can put somebody out while this one opens their account
    return why
  }

  /** It throws what is wrong, after it has done what it could. */
  look = () => this.#oneAtATime(async () => {
    const trouble = await this.#guard().then(() => undefined, (error: Error) => error)
    await this.#compare()
    if (trouble) throw trouble
  })

  /** The whole list of the approval service, in one paper that Pave only carries. It counts as soon as it is written down, and an older one never replaces a newer one. The same one twice does nothing.
   *  The answer says what is true now. 200: whoever is on it is shut, and whoever it asks about is open. 404: the list counts, and somebody it asks about is not open yet. 503: bring it again.
   *  Pave hands on only this number. So the reason stands in our log too. */
  async take(paper: string): Promise<[number, object]> {
    const { keycloak, list, signers, say } = this.#o
    let said: { [name: string]: unknown }
    // How long a paper counts is written in it by whoever signs it (`security-guardrails/approval/calls.ts`), and nowhere here.
    try { said = (await jwtVerify(paper, createLocalJWKSet(signers()), { issuer: 'approval', audience: 'people', typ: 'people-out+jwt', algorithms: ['EdDSA'], requiredClaims: ['exp'] })).payload } catch (error) { say('error', String(error)); return [403, { error: 'refused' }] }
    const { serial, out, asks = [] } = said
    if (!Number.isSafeInteger(serial) || typeof out !== 'object' || !out || !Array.isArray(asks)) return [400, { error: 'a list has a serial number, and says who is out' }]
    const is: Record<string, string> = Object.fromEntries(Object.keys(out).map(who => [who, 'shut'])), wanted = asks.map(String)
    try {
      await this.#oneAtATime(async () => {
        const { lines, version } = await list.lines(), had = lastOf(lines[APPROVAL]), same = JSON.stringify(had.out) === JSON.stringify(out)
        if ((serial as number) < had.serial || (serial === had.serial && !same)) throw new Older(`this list, ${serial}, does not follow the one that counts, ${had.serial}. ${AGAIN}`)
        if (serial !== had.serial) { await list.write({ [APPROVAL]: JSON.stringify({ serial, out }, null, 1) }, version); say('info', `the approval service says who is out: ${Object.keys(out).join(', ') || 'nobody'}`) }
        await this.#guard()
      })
      if (!wanted.length) return [200, { serial, is }]
      // Their line opens the door, and it is read at once. When that takes long, it goes on, and nobody waits for it here: somebody else may have to go meanwhile.
      const why = await Promise.race([this.#oneAtATime(() => this.#compare(true)), later(3_000, undefined, { ref: false })]).then(all => all ?? 'company-org is still being read', (error: Error) => error.message)
      const open = new Set([...(await keycloak.everybody()).values()].filter(u => u.enabled).map(whoIs))
      for (const who of wanted) is[who] = open.has(who) ? 'open' : typeof why === 'string' ? why : why.get(who) ?? 'company-org has no line for them that somebody can read'
    } catch (error) {
      say('error', (error as Error).message)
      return error instanceof Older ? [410, { error: error.message }] : [503, { error: `bring this list again: ${(error as Error).message}` }]
    }
    const shut = wanted.filter(who => is[who] !== 'open').map(who => `${who} is not in yet: ${is[who]}`)
    say('info', shut.join('. ') || `${wanted.join(' and ')} can sign in`)
    return shut.length ? [404, { error: shut.join('. '), serial, is }] : [200, { serial, is }]
  }
}
/** What nobody can read is older than every list. */
const lastOf = (text?: string): { serial: number, out?: unknown } => { try { const { serial, out } = parse(text ?? ''); return { serial: Number(serial) || 0, out } } catch { return { serial: 0 } } }
