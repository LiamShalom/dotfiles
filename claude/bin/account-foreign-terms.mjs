#!/usr/bin/env node
// account-foreign-terms.mjs <companyId>
// Prints JSON: the company's name, the other SideShift company accounts with the same name, and the
// campaign names of those other accounts (normalized, minus names the company itself uses). slack-eyes
// stores it with a channel's account scope, and the reply checks refuse text that names any of them
// (j2 melaxin 11-20: a reply named another "Dr. Melaxin" account's campaigns in J2's channel).
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'

const HOME = homedir()
export const normalize = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
// Short or generic names would match ordinary words.
const MIN_TERM = 8

function envValue(env, key) {
  const line = env.split('\n').find((l) => l.startsWith(`${key}=`))
  if (!line) return ''
  let value = line.slice(key.length + 1).trim()
  while (value.length >= 2 && ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"') && !value.startsWith('"{')))) {
    value = value.slice(1, -1)
  }
  return value
}

function appOptions(admin) {
  const env = readFileSync(join(HOME, '.config/sideshift/env.local'), 'utf8')
  const projectId = envValue(env, 'GOOGLE_PROJECT_ID') || 'sideshift-d84ee'
  const useAdc = ['1', 'true'].includes(envValue(env, 'FIREBASE_ADMIN_USE_ADC').toLowerCase())
  if (!useAdc) {
    const rawJson = envValue(env, 'GOOGLE_SERVICE_ACCOUNT_JSON')
    if (rawJson) {
      try {
        const sa = JSON.parse(rawJson)
        return { credential: admin.credential.cert(sa), projectId: sa.project_id || projectId }
      } catch {}
    }
  }
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS
  return { credential: admin.credential.applicationDefault(), projectId }
}

function openFirestore(name) {
  const require = createRequire(join(HOME, 'sideshift-monorepo/package.json'))
  const admin = require('firebase-admin')
  const app = admin.apps.find((a) => a?.name === name) ?? admin.initializeApp(appOptions(admin), name)
  return { app, db: app.firestore() }
}

export async function foreignTerms(companyId) {
  const { app, db } = openFirestore('foreign-terms')
  const own = await db.doc(`users/${companyId}`).get()
  const name = own.get('name')
  if (!own.exists) throw new Error(`users/${companyId} does not exist`)
  // A company still unnamed after onboarding shares its name with no account, so nothing is foreign.
  if (typeof name !== 'string' || !name.trim()) {
    await app.delete()
    return { companyId, name: '', others: [], terms: [], at: new Date().toISOString() }
  }
  const same = await db.collection('users').where('name', '==', name).select('type').get()
  const others = same.docs.map((d) => d.id).filter((id) => id !== companyId)
  const namesOf = async (ids) => {
    const out = []
    for (let i = 0; i < ids.length; i += 30) {
      const snap = await db.collection('programs').where('companyId', 'in', ids.slice(i, i + 30)).select('name').get()
      out.push(...snap.docs.map((d) => d.get('name')).filter((n) => typeof n === 'string'))
    }
    return out
  }
  const ownNames = (await namesOf([companyId])).map(normalize)
  const brand = normalize(name)
  // A reply shortens names ("Germany UGC" for "Germany - UGC - SideShift"): the name without its last
  // word counts too, unless the company's own campaign names use it.
  const forms = (others.length ? await namesOf(others) : []).map(normalize).flatMap((t) => {
    const words = t.split(' ')
    return words.length >= 3 ? [t, words.slice(0, -1).join(' ')] : [t]
  })
  // Creators on the other accounts' contracts, minus creators the company has too.
  const creatorsOf = async (ids) => {
    const out = []
    for (let i = 0; i < ids.length; i += 30) {
      const snap = await db.collection('contractsv2').where('companyId', 'in', ids.slice(i, i + 30)).select('contractorName').get()
      out.push(...snap.docs.map((d) => d.get('contractorName')).filter((n) => typeof n === 'string'))
    }
    return out.map(normalize)
  }
  const ownCreators = new Set(await creatorsOf([companyId]))
  const creators = (others.length ? await creatorsOf(others) : []).filter((c) => c.split(' ').length >= 2 && !ownCreators.has(c))
  // Who owns each other account (an agency): "UGC World Agency". SideShift itself is the platform's name.
  const owners = []
  for (const id of others) {
    const parent = (await db.doc(`users/${id}`).get()).get('parentCompanyId')
    const owner = parent ? (await db.doc(`users/${parent}`).get()).get('name') : null
    if (typeof owner === 'string' && normalize(owner) !== 'sideshift') {
      const words = normalize(owner).split(' ')
      owners.push(normalize(owner), ...(words.length >= 3 ? [words.slice(0, -1).join(' ')] : []))
    }
  }
  const terms = [...new Set([...forms, ...creators, ...owners])]
    .filter((t) => t.length >= MIN_TERM && t !== brand && !ownNames.some((own) => ` ${own} `.includes(` ${t} `)))
  await app.delete()
  return { companyId, name, others, terms, at: new Date().toISOString() }
}

// Team-member emails each company shares with the saved scope's companies, SideShift staff left out (they sit on
// many teams). A channel scope may be widened without Liam only to companies that share a member.
export async function sharedMembers(saved, added) {
  const { app, db } = openFirestore('shared-members')
  const emailsOf = async (id) => new Set((await db.collection(`users/${id}/members`).select('email').get()).docs
    .map((d) => String(d.get('email') ?? '').trim().toLowerCase()).filter((e) => e.includes('@') && !e.endsWith('@sideshift.app')))
  const known = new Set()
  for (const id of saved) for (const e of await emailsOf(id)) known.add(e)
  const out = {}
  for (const id of added) out[id] = [...await emailsOf(id)].filter((e) => known.has(e))
  await app.delete()
  return out
}

// The SideShift users with this email, and the contracts each added company has with any of them (contractorId,
// or convertedFromCreator for a ghost contract linked to the creator later). The email is read from the Slack
// author of a message in the channel, never taken from an agent: in a creators' channel the reporter is a creator,
// never on a brand's team, so a brand they have a contract with is theirs to ask about.
export async function creatorContracts(email, added) {
  const { app, db } = openFirestore('creator-contracts')
  const wanted = String(email ?? '').trim()
  const users = new Set()
  if (wanted.includes('@')) for (const e of new Set([wanted, wanted.toLowerCase()])) for (const d of (await db.collection('users').where('email', '==', e).select().get()).docs) users.add(d.id)
  const contracts = {}
  for (const id of added) {
    const ids = new Set()
    for (const uid of users) for (const field of ['contractorId', 'convertedFromCreator']) {
      for (const d of (await db.collection('contractsv2').where(field, '==', uid).where('companyId', '==', id).select().get()).docs) ids.add(d.id)
    }
    contracts[id] = [...ids]
  }
  await app.delete()
  return { users: [...users], contracts }
}

if (process.argv[1]?.endsWith('account-foreign-terms.mjs') && process.argv[2] === '--creator-contracts') {
  const [email, added] = [process.argv[3], String(process.argv[4] ?? '').split(',').filter(Boolean)]
  creatorContracts(email, added).then((r) => console.log(JSON.stringify(r)), (e) => { console.error(`account-foreign-terms: ${e.message ?? e}`); process.exit(1) })
} else if (process.argv[1]?.endsWith('account-foreign-terms.mjs') && process.argv[2] === '--shared-members') {
  const [saved, added] = [process.argv[3], process.argv[4]].map((v) => String(v ?? '').split(',').filter(Boolean))
  sharedMembers(saved, added).then((r) => console.log(JSON.stringify(r)), (e) => { console.error(`account-foreign-terms: ${e.message ?? e}`); process.exit(1) })
} else if (process.argv[1]?.endsWith('account-foreign-terms.mjs')) {
  const id = process.argv[2]
  if (!id) { console.error('usage: account-foreign-terms.mjs <companyId>'); process.exit(2) }
  foreignTerms(id).then((r) => console.log(JSON.stringify(r)), (e) => { console.error(`account-foreign-terms: ${e.message ?? e}`); process.exit(1) })
}
