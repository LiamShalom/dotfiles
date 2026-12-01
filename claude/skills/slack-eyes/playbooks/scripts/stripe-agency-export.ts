// Two CSVs for the ad agency, both keyed on sha256(trim(lowercase(email))):
//   subscriptions.csv: one row per Stripe subscription started since 2026-08-15, with the
//     signup source (first and last touch) from the app's own signup record, else Stripe metadata.
//   invoices.csv: one row per paid invoice of those subscriptions (date, amount, plan, reason).
// Read-only: Stripe list calls and the Postgres read replica.
import crypto from 'node:crypto';
import fs from 'node:fs';
import Stripe from 'stripe';
import { getReplicaSql, closePg } from '@sideshiftapp/data-repos';

const outDir = process.argv[2];
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY as string);
const SINCE = Math.floor(Date.UTC(2026, 7, 15) / 1000);
const iso = (t?: number | null) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : '');
const hash = (e?: string | null) => (e ? crypto.createHash('sha256').update(e.trim().toLowerCase()).digest('hex') : '');
const csv = (v: unknown) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const write = (file: string, cols: string[], rows: unknown[][]) =>
  fs.writeFileSync(`${outDir}/${file}`, [cols.join(','), ...rows.map((r) => r.map(csv).join(','))].join('\n') + '\n');

type Touch = Record<string, unknown>;
const TOUCH_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id', 'sideshift_ad_id', 'fbclid', 'landing_page', 'referrer', 'captured_at'];
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const parse = (v: unknown): Touch | null => {
  if (v && typeof v === 'object') return v as Touch;
  if (typeof v === 'string' && v.startsWith('{')) { try { return JSON.parse(v); } catch { return null; } }
  return null;
};
const hasSource = (t: Touch | null) => !!t && (!!str(t.utm_source) || !!str(t.fbclid) || !!str(t.sideshift_ad_id));

(async () => {
  const productName = new Map<string, string>();
  for await (const p of stripe.products.list({ limit: 100 })) productName.set(p.id, p.name);

  const subs: Stripe.Subscription[] = [];
  for await (const s of stripe.subscriptions.list({ status: 'all', created: { gte: SINCE }, limit: 100, expand: ['data.customer'] })) subs.push(s);
  const subIds = new Set(subs.map((s) => s.id));

  const invoices: Stripe.Invoice[] = [];
  for await (const inv of stripe.invoices.list({ status: 'paid', created: { gte: SINCE }, limit: 100 })) invoices.push(inv);
  const subOf = (inv: Stripe.Invoice): string | undefined => {
    const a = inv as unknown as { subscription?: string | { id: string }; parent?: { subscription_details?: { subscription?: string } } };
    return (typeof a.subscription === 'string' ? a.subscription : a.subscription?.id) ?? a.parent?.subscription_details?.subscription;
  };

  const userIds = [...new Set(subs.map((s) => (s.customer as Stripe.Customer)?.metadata?.userId).filter(Boolean))] as string[];
  const sql = await getReplicaSql();
  const persons = new Map<string, { utms: Touch | null; first: Touch | null; last: Touch | null }>();
  for (let i = 0; i < userIds.length; i += 1000) {
    const rows = await sql`select id, utms, attribution_first, attribution_last from persons where id = any(${userIds.slice(i, i + 1000)})`;
    for (const r of rows) persons.set(r.id, { utms: r.utms, first: r.attribution_first, last: r.attribution_last });
  }
  await closePg();

  const subCols = ['email_sha256', 'stripe_customer_id', 'subscription_id', 'plan', 'interval', 'status', 'subscription_created',
    'trial_start', 'trial_end', 'first_payment_date', 'first_payment_usd', 'renewal_count', 'total_paid_usd',
    'cancel_requested_date', 'access_ends_date', 'source_found_in',
    ...TOUCH_KEYS.map((k) => `first_${k}`), ...TOUCH_KEYS.map((k) => `last_${k}`)];
  const subRows: unknown[][] = [];
  const meta = new Map<string, { hash: string; customer: string }>();
  const stats = { rows: 0, signup: 0, stripe: 0, none: 0 };
  for (const s of subs) {
    const c = typeof s.customer === 'object' ? (s.customer as Stripe.Customer) : null;
    if (!c || (c as unknown as { deleted?: boolean }).deleted) continue;
    const h = hash(c.email);
    meta.set(s.id, { hash: h, customer: c.id });
    const paid = invoices.filter((i) => subOf(i) === s.id && i.amount_paid > 0).sort((a, b) => a.created - b.created);
    const price = s.items?.data?.[0]?.price;
    const md: Touch = { ...(c.metadata ?? {}), ...(s.metadata ?? {}) };
    const p = persons.get(str(c.metadata?.userId));
    // The app's signup record first; Stripe metadata only when the record has no source.
    let first: Touch | null = null, last: Touch | null = null, found = 'none';
    if (p && (hasSource(p.first) || hasSource(p.last) || hasSource(p.utms))) {
      first = hasSource(p.first) ? p.first : hasSource(p.utms) ? p.utms : p.last;
      last = hasSource(p.last) ? p.last : first;
      found = 'signup_record';
    } else {
      const mf = parse(md.attribution_first), ml = parse(md.attribution_last);
      const flat: Touch = Object.fromEntries(TOUCH_KEYS.map((k) => [k, md[k] ?? md[`first_${k}`]]));
      if (hasSource(mf) || hasSource(ml) || hasSource(flat)) {
        first = hasSource(mf) ? mf : hasSource(flat) ? flat : ml;
        last = hasSource(ml) ? ml : first;
        found = 'stripe_metadata';
      }
    }
    stats.rows++; stats[found === 'signup_record' ? 'signup' : found === 'stripe_metadata' ? 'stripe' : 'none']++;
    subRows.push([
      h, c.id, s.id, productName.get(price?.product as string) || price?.nickname || '', price?.recurring?.interval ?? '', s.status,
      iso(s.created), iso(s.trial_start), iso(s.trial_end),
      iso(paid[0]?.status_transitions?.paid_at ?? paid[0]?.created), paid[0] ? (paid[0].amount_paid / 100).toFixed(2) : '',
      paid.slice(1).filter((i) => i.billing_reason === 'subscription_cycle').length,
      (paid.reduce((n, i) => n + i.amount_paid, 0) / 100).toFixed(2),
      iso(s.canceled_at), iso(s.ended_at ?? s.cancel_at), found,
      ...TOUCH_KEYS.map((k) => str(first?.[k])), ...TOUCH_KEYS.map((k) => str(last?.[k])),
    ]);
  }
  write('sideshift-subscriptions-since-2026-08-15.csv', subCols, subRows);

  const invCols = ['email_sha256', 'stripe_customer_id', 'subscription_id', 'invoice_id', 'paid_date', 'amount_paid_usd', 'plan', 'billing_reason'];
  const invRows: unknown[][] = [];
  for (const inv of invoices.sort((a, b) => a.created - b.created)) {
    const sid = subOf(inv);
    if (!sid || !subIds.has(sid) || inv.amount_paid <= 0) continue;
    const m = meta.get(sid);
    if (!m) continue;
    const plans = [...new Set(inv.lines.data.filter((l) => l.amount > 0).map((l) => {
      const a = l as unknown as { price?: { product?: string }; pricing?: { price_details?: { product?: string } } };
      return productName.get(a.price?.product ?? a.pricing?.price_details?.product ?? '') ?? '';
    }).filter(Boolean))].join(' + ');
    invRows.push([m.hash, m.customer, sid, inv.id, iso(inv.status_transitions?.paid_at ?? inv.created), (inv.amount_paid / 100).toFixed(2), plans, inv.billing_reason ?? '']);
  }
  write('sideshift-paid-invoices-since-2026-08-15.csv', invCols, invRows);
  console.log(JSON.stringify({ ...stats, persons: persons.size, userIds: userIds.length, invoices: invRows.length }));
})().catch((e) => { console.error(e?.type ?? '', e?.message ?? e); process.exit(1); });
