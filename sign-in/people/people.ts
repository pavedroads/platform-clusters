// What the program does: a look each half minute, and a list of the approval service as soon as it comes. One thing after the other changes accounts, and the files of GitHub are read beside that: somebody may have to go meanwhile.
import { setTimeout as later } from 'node:timers/promises'
import { createLocalJWKSet, type JSONWebKeySet, jwtVerify } from 'jose'
import type { Keycloak } from './keycloak.ts'
import { APPROVAL, FORGOTTEN, type Lines, linesFor, type List, type OutList, readList, strayLines } from './list.ts'
import type { Person, Said } from './org.ts'
import { bringInStep, keepOut } from './step.ts'

/** `org`: main of company-org. `signers`: the public keys of the approval service, read for each paper, so a new one counts without a restart. */
type Parts = { keycloak: Keycloak, list: OutList, org: { head: () => Promise<string>, said: (head: string) => Promise<Said> }, agreed: () => string, signers: () => JSONWebKeySet, say: (level: string, text: string) => void }
const TEN_MINUTES = 600_000, TEN_SECONDS = 10_000
/** What nobody can read is older than every list. */
const lastOf = ({ [APPROVAL]: text }: Lines): Pick<List, 'serial' | 'out'> => { try { return readList({ [APPROVAL]: text }) } catch { return { serial: 0, out: new Map() } } }

export class People {
  /** /ready shows it. `trouble`: what the last look could not do. */
  readonly state = { commit: '', looked: 0, compared: 0, trouble: '', problems: [] as string[] }
  readonly #o: Parts
  #running: Promise<unknown> = Promise.resolve()
  #shut = { version: '', at: 0 }       // everybody on this version of the list was shut then
  #reads = { begun: 0, used: 0 }       // of the files of company-org
  #why = new Map<string, string>()     // why somebody was not let in, by the last comparison
  constructor(parts: Parts) { this.#o = parts }

  #oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#running.then(work, work)
    this.#running = next.catch(() => {})
    return next
  }

  /** The list comes first. It counts by itself, also while GitHub is silent, and where a comparison would leave an account alone. Returns which line has an account that can't be shut now, and why. `age`: when everybody on it was shut not longer ago than this, nobody looks again. */
  async #guard(age = TEN_MINUTES): Promise<Map<string, string>> {
    const { keycloak, list, say } = this.#o, { version, out } = await list.read().catch(error => { throw new Error(`Nobody can tell who is out, so nobody new comes in. ${error.message}`) })
    if (version === this.#shut.version && Date.now() - this.#shut.at < age) return new Map()
    const { done, failed } = await keepOut(out, keycloak)
    for (const line of done) say('warn', line)
    if (version !== this.#shut.version) this.state.compared = 0      // whoever is no longer on it comes in with the next comparison
    this.#shut = { version, at: failed.size ? 0 : Date.now() }
    return failed
  }
  #guarded = async () => { const failed = await this.#guard(); if (failed.size) throw new Error([...new Set(failed.values())].join('. ')) }

  /** Did main of company-org or the list move? Then all of it is compared, and every ten minutes too. */
  async #compare(atOnce = false): Promise<void> {
    const { keycloak, list, org, agreed, say } = this.#o, { state } = this, read = ++this.#reads.begun, head = await org.head()
    state.looked = Date.now()
    if (!atOnce && head === state.commit && Date.now() - state.compared < TEN_MINUTES) return
    const said = await org.said(head)
    await this.#oneAtATime(async () => {
      if (read < this.#reads.used) return      // somebody began to read later, and was quicker
      this.#reads.used = read
      let silent = false
      const now = () => list.read().catch(() => { silent = true }), first = await now()
      // Right before an account opens, the list is read once more. Whoever is in and has a line of their own there was shut already, so only their first account is left to ask about.
      const keptOut = async (p: Person, opens: boolean): Promise<string | undefined> => {
        const all = opens ? await now() : first, line = all && linesFor(p).find(one => (opens || one === p.first) && all.out.has(one))
        return line ? `they are on the list of those who are out: ${all!.out.get(line)}` : !opens ? undefined : all ? all.old : 'nobody can tell who is out'
      }
      const { done, why } = await bringInStep(said, keycloak, agreed(), keptOut), problems = [...said.problems, ...first ? Object.values(strayLines(first, said)).flat() : []]
      for (const line of problems) say('warn', line)
      for (const line of done) say(line.startsWith('HELD') ? 'error' : 'info', line)
      Object.assign(state, { commit: head, compared: silent ? 0 : Date.now(), problems: [...problems, ...done.filter(d => d.startsWith('HELD'))] })
      this.#why = why
      if (done.length) await this.#guarded()      // by hand is a program of its own, and can put somebody out while this one opens their account
    })
  }

  /** It throws all that is wrong, after it has done what it could. */
  async look(): Promise<void> {
    const wrong: string[] = []
    for (const work of [() => this.#oneAtATime(this.#guarded), () => this.#compare()]) await work().catch((error: Error) => wrong.push(error.message))
    this.state.trouble = [...new Set(wrong)].join('. ')
    if (wrong.length) throw new Error(this.state.trouble)
  }

  /** The whole list of the approval service, in one paper that Pave only carries. It counts as soon as it is written down, and an older one never replaces a newer one. The same one twice does no harm.
   *  `after`: the lists that the same memory sent before, and the first of them is the last one that it heard back from us about. Is the one that counts here a newer one, and not among them? Then that memory is an older copy, and whoever it has forgotten stays out by a line by hand.
   *  The answer says what is true now for whoever it `asks` about. 200: they are shut when they are on the list, and open when they are not. 404: the list counts, and somebody is not there yet. 410: it is an older one. 503: bring it again.
   *  Pave hands on only this number. So the reason stands in our log too. */
  async take(paper: string): Promise<[number, object]> {
    const { keycloak, list, signers, say } = this.#o
    let said: { [name: string]: unknown }
    // How long a paper counts is written in it by whoever signs it (`security-guardrails/approval/calls.ts`), and nowhere here.
    try { said = (await jwtVerify(paper, createLocalJWKSet(signers()), { issuer: 'approval', audience: 'people', typ: 'people-out+jwt', algorithms: ['EdDSA'], requiredClaims: ['exp'] })).payload } catch (error) { say('error', String(error)); return [403, { error: 'refused' }] }
    const { serial, after, out, asks } = said as { serial: number, after: number[], out: Lines, asks: string[] }
    if (!Number.isSafeInteger(serial) || typeof out !== 'object' || !out || !Array.isArray(after) || !Array.isArray(asks)) return [400, { error: 'a list has a serial number, and says who is out, which lists came before it, and whom it asks about' }]
    try {
      const failed = await this.#oneAtATime(async () => {
        const { lines, version } = await list.lines(), had = lastOf(lines), known = had.serial > 0 && (after.includes(had.serial) || had.serial < after[0]!)
        const forgotten = [...had.out].filter(([who, word]) => !known && out[who] !== word && !Object.hasOwn(lines, who))      // another word is another reason, and that one can be over soon
        if (serial < had.serial) return `this list, ${serial}, is older than the one that counts, ${had.serial}`
        if (serial !== had.serial || JSON.stringify([...had.out]) !== JSON.stringify(Object.entries(out))) {
          await list.write({ ...Object.fromEntries(forgotten.map(([who, word]) => [who, `${word}. ${FORGOTTEN}`])), [APPROVAL]: JSON.stringify({ serial, out }, null, 1) }, version)
          say('info', `the approval service says who is out: ${Object.keys(out).join(', ') || 'nobody'}`)
          for (const [who] of forgotten) say('error', `${who} stays out by a line by hand. ${FORGOTTEN}`)
        }
        return this.#guard(TEN_SECONDS)
      })
      if (typeof failed === 'string') { say('error', failed); return [410, { error: failed }] }
      const is: Lines = Object.fromEntries(Object.keys(out).map(who => [who, failed.get(who) ?? 'shut'])), back = asks.filter(who => !Object.hasOwn(out, who))
      if (back.length) {
        // Their line opens the door, and it is read at once. When that takes long, it goes on, and nobody waits for it here.
        const trouble = await Promise.race([this.#compare(true), later(3_000, 'company-org is still being read', { ref: false })]).catch((error: Error) => error.message), open = new Set([...(await keycloak.everybody()).values()].filter(u => u.enabled).flatMap(linesFor))
        for (const who of back) is[who] = open.has(who) ? 'open' : `${who} is not in yet: ${trouble ?? this.#why.get(who) ?? 'company-org has no line for them that somebody can read'}`
      }
      const not = asks.map(who => is[who]!).filter(word => word !== 'shut' && word !== 'open')
      say('info', not.join('. ') || `${asks.map(who => `${who} is ${is[who]}`).join(', ') || 'the list is here'}`)
      return not.length ? [404, { error: not.join('. '), serial, is }] : [200, { serial, is }]
    } catch (error) { say('error', (error as Error).message); return [503, { error: `bring this list again: ${(error as Error).message}` }] }
  }
}
