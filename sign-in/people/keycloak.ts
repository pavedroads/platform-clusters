// The few things we ask of Keycloak's admin interface. Signs in with the pod's own short pass, so there is no secret.
import { readFileSync } from 'node:fs'
import type { Person } from './org.ts'
import { standIn } from './stand-in.ts'

export type Now = {
  id: string, name: string, enabled: boolean, number?: string
  groups: string[], mark?: string
  wasGuest?: string[]      // the numbers of those whose time as a guest ended under this name. An empty one is from before we wrote numbers down, and counts for the name
}

const shown = (name: string) => {
  const [first, ...rest] = name.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1))
  return { firstName: first, lastName: rest.join(' ') }
}

/** What stands beside an account. The two last names are older than the list `people-out`, and only the end of a visit is written there now. */
const notes = (mark?: string, wasGuest?: string[]) => ({ ...(mark ? { mark: [mark] } : {}), ...(wasGuest ? { putOut: ['was a guest'], putOutNumber: wasGuest } : {}) })

// The whole account of one person, as Keycloak takes it.
export function account(p: Person, seed: string, open: boolean, wasGuest?: string[]) {
  const own = p.invented ? standIn(seed, p.name) : undefined
  return {
    username: p.name, enabled: open, ...shown(p.name),
    attributes: notes(own?.mark, wasGuest),
    groups: p.groups.map(g => `/${g}`),
    federatedIdentities: p.number ? [{ identityProvider: 'github', userId: p.number, userName: p.number }] : [],
    credentials: own ? [
      { type: 'password', value: own.password, temporary: false },
      {
        type: 'otp', userLabel: 'stand-in',
        secretData: JSON.stringify({ value: own.secret }),
        credentialData: JSON.stringify({ subType: 'totp', digits: 6, counter: 0, period: 30, algorithm: 'HmacSHA1', secretEncoding: 'BASE32' }),
      },
    ] : [],
  }
}

/** "fetch failed" helps nobody. This says who does not answer, and why. */
export const reach = (url: string, init: RequestInit) => fetch(url, init).catch(error => { throw new Error(`${new URL(url).host} does not answer: ${error.cause?.code ?? error.message}`) })

export class Keycloak {
  #realm: string
  #passFile: string
  #seed: string
  #pass = { value: '', until: 0 }
  #groups = new Map<string, string>()

  constructor(realm: string, passFile: string, seed: string) {
    this.#realm = realm
    this.#passFile = passFile
    this.#seed = seed
  }

  async #signIn(): Promise<string> {
    if (Date.now() < this.#pass.until) return this.#pass.value
    const answer = await reach(`${this.#realm}/protocol/openid-connect/token`, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: 'people',
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: readFileSync(this.#passFile, 'utf8').trim(),
      }),
    })
    if (!answer.ok) throw new Error(`the sign-in refused the program people: ${answer.status} ${(await answer.text()).slice(0, 200)}`)
    const { access_token, expires_in } = await answer.json() as any
    this.#pass = { value: access_token, until: Date.now() + (expires_in - 30) * 1000 }
    return access_token
  }

  async #ask(method: string, path: string, body?: unknown): Promise<any> {
    const answer = await reach(this.#realm.replace('/realms/', '/admin/realms/') + path, {
      method,
      signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${await this.#signIn()}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (method === 'DELETE' && answer.status === 404) return undefined
    const text = await answer.text()
    if (!answer.ok) throw new Error(`${method} ${path}: ${answer.status} ${text.slice(0, 200)}`)
    return text ? JSON.parse(text) : undefined
  }

  async everybody(): Promise<Map<string, Now>> {
    this.#groups = new Map((await this.#ask('GET', '/groups?max=2000')).map((g: any) => [g.name, g.id]))
    const all = new Map<string, Now>()
    for (let first = 0; ; first += 100) {
      const some = await this.#ask('GET', `/users?briefRepresentation=false&first=${first}&max=100`)
      for (const u of some) {
        const [groups, links] = await Promise.all([this.#ask('GET', `/users/${u.id}/groups?max=500`), this.#ask('GET', `/users/${u.id}/federated-identity`)])
        if (u.username.startsWith('service-account-') && !links.length && !u.attributes?.mark) continue      // a program, and nobody of ours
        all.set(u.username, {
          id: u.id, name: u.username, enabled: u.enabled,
          number: links.find((l: any) => l.identityProvider === 'github')?.userId,
          groups: groups.map((g: any) => g.name).sort(),
          mark: u.attributes?.mark?.[0], ...(u.attributes?.putOut?.[0] === 'was a guest' ? { wasGuest: u.attributes.putOutNumber ?? [] } : {}),
        })
      }
      if (some.length < 100) return all
    }
  }

  async #group(name: string): Promise<string> {
    if (!this.#groups.has(name)) {
      await this.#ask('POST', '/groups', { name })
      this.#groups = new Map((await this.#ask('GET', '/groups?max=2000')).map((g: any) => [g.name, g.id]))
    }
    return this.#groups.get(name)!
  }

  #put = (now: Now, enabled: boolean, wasGuest = now.wasGuest) => this.#ask('PUT', `/users/${now.id}`, { username: now.name, enabled, ...shown(now.name), attributes: notes(now.mark, wasGuest) })

  async add(p: Person, open: boolean, wasGuest?: string[]) {
    for (const g of p.groups) await this.#group(g)
    await this.#ask('POST', '/users', account(p, this.#seed, open, wasGuest))
  }

  /** Brings an account in line with its person. It is shut first and opened last, so nobody comes in with what was somebody else's. True when something was different. */
  async mend(p: Person, now: Now, open: boolean): Promise<boolean> {
    if (now.mark !== (p.invented ? standIn(this.#seed, p.name).mark : undefined)) {      // another password, or an invented name that is a real account now
      await this.#ask('DELETE', `/users/${now.id}`)
      await this.add(p, open, now.wasGuest)
      return true
    }
    const other = p.number !== now.number, more = p.groups.filter(g => !now.groups.includes(g)), less = now.groups.filter(g => !p.groups.includes(g))
    if (other || (now.enabled && !open)) await this.shut(now)
    if (other) await this.#link(now, p.number)
    for (const g of more) await this.#ask('PUT', `/users/${now.id}/groups/${await this.#group(g)}`)
    for (const g of less) await this.#ask('DELETE', `/users/${now.id}/groups/${await this.#group(g)}`)
    if (open && (other || !now.enabled)) await this.#put(now, true)
    return other || now.enabled !== open || more.length + less.length > 0
  }

  async #link(now: Now, number?: string) {
    if (now.number) await this.#ask('DELETE', `/users/${now.id}/federated-identity/github`)
    if (number) await this.#ask('POST', `/users/${now.id}/federated-identity/github`, { identityProvider: 'github', userId: number, userName: number })
  }

  /** Ends every session, and takes the second factor away: whoever comes back registers a new one. Did it stop halfway before? Then this does the rest. True when there was something to shut. */
  async shut(now: Now, wasGuest = now.wasGuest): Promise<boolean> {
    if (now.enabled || wasGuest !== now.wasGuest) await this.#put(now, false, wasGuest)
    const sessions = now.enabled || (await this.#ask('GET', `/users/${now.id}/sessions`)).length > 0
    if (sessions) await this.#ask('POST', `/users/${now.id}/logout`)
    const keys = (await this.#ask('GET', `/users/${now.id}/credentials`)).filter((c: any) => c.type === 'webauthn')
    for (const c of keys) await this.#ask('DELETE', `/users/${now.id}/credentials/${c.id}`)
    return sessions || keys.length > 0
  }

  /** Their line is gone, so the link and the groups go too. `over`: it was a visit, and that stays written down with their number. Returns what is left of the account. */
  async gone(now: Now, over: boolean): Promise<Now> {
    const wasGuest = over ? [...new Set([...now.wasGuest ?? [], ...(now.number ? [now.number] : [])])] : now.wasGuest
    await this.shut(now, wasGuest)
    await this.#link(now)
    for (const g of now.groups) await this.#ask('DELETE', `/users/${now.id}/groups/${await this.#group(g)}`)
    return { ...now, enabled: false, number: undefined, groups: [], wasGuest }
  }

  // Did somebody with this GitHub number sign in lately, and was refused for want of a line? That proves the account and opens nothing.
  async proved(number: string, days = 14): Promise<boolean> {
    const tries = await this.#ask('GET', `/events?type=IDENTITY_PROVIDER_FIRST_LOGIN_ERROR&dateFrom=${Date.now() - days * 86_400_000}&direction=desc&max=1000`)
    return tries.some((t: any) => t.error === 'access_denied' && t.details?.identity_provider === 'github' && t.details?.identity_provider_identity === number)
  }
}
