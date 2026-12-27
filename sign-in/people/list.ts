// Who is out. The ConfigMap `people-out` says it for both ways of the sign-in, and nothing else does. "approval.yaml" is the last list of the approval service.
// Every other line was written by hand, and stays until somebody takes it away by hand.
// A line goes by the number of an account on GitHub, because its name can go to somebody else. While nobody knows the number it is "github.NAME". An invented person has no account, and goes by the name.
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { reach } from './keycloak.ts'
import type { Said } from './org.ts'

export const APPROVAL = 'approval.yaml'
export type Lines = Record<string, string>
/** `byHand`: these lines as somebody wrote them. `old`: the list from before this one still stands there, and somebody has to compare the two. Until then nobody new comes in. */
export type List = { version: string, serial: number, out: Map<string, string>, byHand: string[], old?: string }
export const FORGOTTEN = 'The approval service has forgotten this, because it came back from an older copy of its memory'

/** Each line that keeps this account out. `first`: the number of the first account of the same person. */
export const linesFor = ({ name, number, first }: { name: string, number?: string, first?: string }): string[] => number ? [number, `github.${name}`, ...(first ? [first] : [])] : [name]
export const patch = (lines: object): string => `kubectl --context k3d-platform -n sign-in patch configmap people-out --type merge -p '${JSON.stringify({ data: lines })}'`

/** Throws when nobody can tell who is out. */
export function readList({ [APPROVAL]: text, out: before, ...lines }: Lines, version = ''): List {
  if (text === undefined) throw new Error(`people-out has no ${APPROVAL} yet, and the approval service sends it within the hour. Is nobody out? Then write an empty list: ${patch({ [APPROVAL]: 'out: {}' })}`)
  const said = parse(text)
  if (typeof said?.out !== 'object' || !said.out || Array.isArray(said.out)) throw new Error(`${APPROVAL} in people-out does not say who is out`)
  const old = `"out" in people-out is the list from before. Whoever the approval page does not name, and still has to stay out, goes in by hand. Then take it away: ${patch({ out: null })}`
  return { version, serial: Number(said.serial) || 0, ...(before ? { old } : {}), byHand: Object.keys(lines), out: new Map([...Object.entries(said.out), ...Object.entries(lines)].map(([who, word]) => [who.toLowerCase(), String(word ?? '').trim() || 'by hand'])) }
}

/** Lines by hand that somebody has to look at. `wrong`: whoever wrote it thinks that it keeps somebody out, and it does not. `idle`: it does no harm. A number without an account here is what is left when their line in company-org has gone too. */
export function strayLines({ byHand, out, old }: List, { people, waiting }: Said): { wrong: string[], idle: string[] } {
  const wrong = old ? [old] : [], idle: string[] = [], all = new Set([...people.values()].flatMap(linesFor))
  for (const line of byHand) {
    const who = line.toLowerCase(), word = out.get(who)!, real = people.get(who), gone = `Is their line gone? Then take this one away too: ${patch({ [line]: null })}`
    if (word.endsWith(FORGOTTEN)) idle.push(`people-out: ${line} stays out. ${word}. So put them out on its page once more, or let them in by hand`)
    else if (all.has(who)) continue
    else if (/^[1-9]\d*$/.test(line)) idle.push(`people-out: no account in company-org has the number ${line}. Is it a mistake? Then somebody can still sign in who should not. ${gone}`)
    else if (real) wrong.push(`people-out: "${line}" is a real account, and only its number counts. Write ${real.number} instead`)
    else wrong.push(`people-out: "${line}" fits nobody in company-org. ${waiting.length ? `Teams that can't be read: ${waiting.join(', ')}. Mend them first` : `Is it a mistake? Then somebody can still sign in who should not. ${gone}`}`)
  }
  return { wrong, idle }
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
