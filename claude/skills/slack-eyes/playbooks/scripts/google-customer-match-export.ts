// Google Ads Customer Match file of SideShift's paying customers (every Stripe customer with a
// paid invoice over $0, all time). Columns follow Google's upload template: Email, Phone,
// First Name, Last Name, Country, Zip. Email, phone and names are normalized and SHA-256 hashed
// as Google asks; country and zip stay plain. Phone is E.164 before hashing.
// Sources: the Stripe customer, then the paid invoice's customer fields, then the app's persons
// row (via customer.metadata.userId). Read-only: Stripe list calls and the Postgres read replica.
import crypto from 'node:crypto';
import fs from 'node:fs';
import Stripe from 'stripe';
import { getReplicaSql, closePg } from '@sideshiftapp/data-repos';

const outDir = process.argv[2];
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY as string);
const sha = (s: string) => (s ? crypto.createHash('sha256').update(s).digest('hex') : '');
const norm = (s?: string | null) => (s ?? '').trim().toLowerCase();
const clean = (s?: string | null) => (s ?? '').trim();

function e164(raw?: string | null, country?: string): string {
  const s = clean(raw);
  if (!s) return '';
  const digits = s.replace(/\D/g, '');
  if (s.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : '';
  if (country === 'US' || country === 'CA') {
    if (digits.length === 10) return `+1${digits}`;
    if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  }
  return '';
}

function splitName(name: string): [string, string] {
  const parts = clean(name).split(/\s+/).filter(Boolean);
  if (parts.length < 2) return [parts[0] ?? '', ''];
  return [parts[0], parts.slice(1).join(' ')];
}

const csv = (v: unknown) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

type Inv = { name?: string; phone?: string; country?: string; zip?: string; email?: string };

(async () => {
  // Open the replica first: opening it after the long Stripe phase timed out twice on a loaded Mac.
  const sql = await getReplicaSql();
  await sql`select 1`;
  const fromInvoice = new Map<string, Inv>();
  for await (const inv of stripe.invoices.list({ status: 'paid', limit: 100 })) {
    if (inv.amount_paid <= 0) continue;
    const cid = typeof inv.customer === 'string' ? inv.customer : inv.customer?.id;
    if (!cid) continue;
    const prev = fromInvoice.get(cid) ?? {};
    fromInvoice.set(cid, {
      name: prev.name || clean(inv.customer_name),
      phone: prev.phone || clean(inv.customer_phone),
      country: prev.country || clean(inv.customer_address?.country),
      zip: prev.zip || clean(inv.customer_address?.postal_code),
      email: prev.email || clean(inv.customer_email),
    });
  }

  const customers: Stripe.Customer[] = [];
  const ids = [...fromInvoice.keys()];
  for (let i = 0; i < ids.length; i += 10) {
    const batch = await Promise.all(ids.slice(i, i + 10).map((id) => stripe.customers.retrieve(id)));
    for (const c of batch) if (!(c as { deleted?: boolean }).deleted) customers.push(c as Stripe.Customer);
  }

  const userIds = [...new Set(customers.map((c) => c.metadata?.userId).filter(Boolean))] as string[];
  const persons = new Map<string, { name: string; phone: string; country: string; email: string }>();
  for (let i = 0; i < userIds.length; i += 1000) {
    const rows = await sql`select id, name, phone, country, email from persons where id = any(${userIds.slice(i, i + 1000)})`;
    for (const r of rows) persons.set(r.id, r as never);
  }
  await closePg();

  const seen = new Set<string>();
  const rows: string[][] = [];
  const stats = { payingCustomers: customers.length, rows: 0, skippedInternal: 0, skippedNoEmail: 0, dupEmail: 0, phone: 0, name: 0, lastName: 0, country: 0, zip: 0 };
  for (const c of customers) {
    const inv = fromInvoice.get(c.id) ?? {};
    const p = persons.get(c.metadata?.userId ?? '');
    const email = norm(c.email || inv.email || p?.email);
    if (!email) { stats.skippedNoEmail++; continue; }
    if (email.endsWith('@sideshift.app')) { stats.skippedInternal++; continue; }
    // Google's rule: drop dots in the local part of gmail.com / googlemail.com addresses.
    const [local, domain] = email.split('@');
    const matchEmail = domain === 'gmail.com' || domain === 'googlemail.com' ? `${local.replace(/\./g, '')}@${domain}` : email;
    if (seen.has(matchEmail)) { stats.dupEmail++; continue; }
    seen.add(matchEmail);
    const country = (clean(c.address?.country) || inv.country || clean(p?.country)).toUpperCase();
    const zip = clean(c.address?.postal_code) || inv.zip || '';
    const phone = e164(c.phone, country) || e164(inv.phone, country) || e164(p?.phone, country);
    const [first, last] = splitName(clean(c.name) || inv.name || clean(p?.name));
    rows.push([sha(matchEmail), sha(phone), sha(norm(first)), sha(norm(last)), /^[A-Z]{2}$/.test(country) ? country : '', country ? zip : '']);
    stats.rows++;
    if (phone) stats.phone++;
    if (first) stats.name++;
    if (last) stats.lastName++;
    if (country) stats.country++;
    if (country && zip) stats.zip++;
  }

  const header = ['Email', 'Phone', 'First Name', 'Last Name', 'Country', 'Zip'];
  fs.writeFileSync(`${outDir}/sideshift-customers-google-customer-match.csv`, [header.join(','), ...rows.map((r) => r.map(csv).join(','))].join('\n') + '\n');
  console.log(JSON.stringify(stats));
})().catch((e) => { console.error(e?.type ?? '', e?.message ?? e); process.exit(1); });
