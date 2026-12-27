// Who is out. The ConfigMap `people-out` says it for both ways of the sign-in, and nothing else does. "approval.yaml" is the last list of the approval service.
// Every other line was written by hand, and stays until somebody takes it away by hand.
// A line goes by the number of an account on GitHub, because its name can go to somebody else. Only whoever has no number goes by the name: the invented people.
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { reach } from './keycloak.ts'
import type { Said } from './org.ts'

export const APPROVAL = 'approval.yaml'
export type Lines = Record<string, string>
/** `old`: the list from before this one still stands there, and somebody has to compare the two. Until then nobody new comes in. */
export type List = { version: string, serial: number, out: Map<string, string>, byHand: string[], old?: string }

/** What an account goes by. */
export const whoIs = (one: { name: string, number?: string }): string => one.number ?? one.name
export const patch = (lines: object): string => `kubectl --context k3d-platform -n sign-in patch configmap people-out --type merge -p '${JSON.stringify({ data: lines })}'`

/** Throws when nobody can tell who is out. */
export function readList({ [APPROVAL]: text, ...lines }: Lines, version = ''): List {
  if (text === undefined) throw new Error(`people-out has no ${APPROVAL} yet, and the approval service sends it within the hour. Is nobody out? Then write an empty list: ${patch({ [APPROVAL]: 'out: {}' })}`)
  const said = parse(text)
  if (typeof said?.out !== 'object' || !said.out || Array.isArray(said.out)) throw new Error(`${APPROVAL} in people-out does not say who is out`)
  const old = `"out" in people-out is the list from before. Whoever the approval page does not name, and still has to stay out, goes in by hand. Then take it away: ${patch({ out: null })}`
  const byHand = Object.entries(lines).filter(([who]) => who !== 'out').map(([who, word]) => [who.toLowerCase(), word.trim() || 'by hand'] as const)
  return { version, serial: Number(said.serial ?? 0), ...(lines.out ? { old } : {}), byHand: byHand.map(([who]) => who), out: new Map([...Object.entries(said.out).map(([who, word]) => [who.toLowerCase(), String(word || 'by hand')] as const), ...byHand]) }
}

/** Lines by hand that keep nobody out. Whoever wrote one thinks that it does. */
export function idle({ byHand, old }: List, { people, waiting }: Said): string[] {
  const all = [...people.values()]
  return [...(old ? [old] : []), ...byHand.filter(who => !all.some(p => whoIs(p) === who)).map(who => {
    const real = people.get(who)
    if (real) return `people-out: "${who}" is a real account, and only its number counts. Write ${real.number} instead`
    return `people-out: "${who}" fits nobody in company-org. ${waiting.length ? `Teams that can't be read: ${waiting.join(', ')}. Mend them first` : `Is it a mistake? Then somebody can still sign in who should not. Is their line gone? Then take this one away too: ${patch({ [who]: null })}`}`
  })]
}

/** The list where Kubernetes keeps it. */
export class OutList {
  readonly #address: string
  readonly #passFile: string
  constructor(address: string, passFile: string) { this.#address = address; this.#passFile = passFile }

  async #ask(method: 'GET' | 'PATCH', body?: object): Promise<{ lines: Lines, version: string }> {
    const answer = await reach(this.#address, {
      method, signal: AbortSignal.timeout(10_000), ...(body ? { body: JSON.stringify(body) } : {}),
      headers: { authorization: `Bearer ${readFileSync(this.#passFile, 'utf8').trim()}`, 'content-type': 'application/merge-patch+json' },
    })
    if (!answer.ok) throw new Error(`Kubernetes answers ${answer.status} to ${method} people-out`)
    const { metadata, data } = await answer.json() as any
    return { lines: data ?? {}, version: metadata.resourceVersion }
  }
  lines = () => this.#ask('GET')
  read = async (): Promise<List> => { const { lines, version } = await this.lines(); return readList(lines, version) }
  /** These lines only: null takes one away. With `version` only when nobody has written there since. */
  write = (lines: Record<string, string | null>, version?: string) => this.#ask('PATCH', { data: lines, ...(version ? { metadata: { resourceVersion: version } } : {}) })
}
