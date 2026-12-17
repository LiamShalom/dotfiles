#!/usr/bin/env node
// Run one SQL statement (or a file of statements) on the PRODUCTION Postgres primary
// as liam@sideshift.app (gcloud ADC + Cloud SQL IAM auth; DML on every public table).
// Dry run by default: runs inside a transaction, prints the result, then ROLLS BACK.
// --apply commits. Refuses if the connection lands on a replica.
//
//   prod-pg-write "update t set active=false where id='x' returning id"
//   prod-pg-write --file fix.sql --apply
const fs = require('fs');
const { createRequire } = require('module');
const req = createRequire('/Users/liamshalom/sideshift-monorepo/package.json');
const { Connector, IpAddressTypes, AuthTypes } = req('@google-cloud/cloud-sql-connector');
const pg = req('pg');

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const fileIdx = args.indexOf('--file');
const sqlText = fileIdx >= 0 ? fs.readFileSync(args[fileIdx + 1], 'utf8') : args.filter((a) => !a.startsWith('--'))[0];
if (!sqlText) {
  console.error('usage: prod-pg-write "<sql>" | --file <path> [--apply]');
  process.exit(2);
}

// A service-account key in the environment makes the connector sign in as that SA, not Liam.
for (const k of ['GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_SERVICE_ACCOUNT_JSON', 'CLOUD_SQL_SERVICE_ACCOUNT_JSON']) delete process.env[k];

(async () => {
  const connector = new Connector();
  const opts = await connector.getOptions({
    instanceConnectionName: 'sideshift-d84ee:us-east4:sideshift-sql-east4',
    ipType: IpAddressTypes.PUBLIC,
    authType: AuthTypes.IAM,
  });
  const client = new pg.Client({ ...opts, user: 'liam@sideshift.app', database: 'sideshift' });
  await client.connect();
  try {
    const id = (await client.query('select current_user as user, pg_is_in_recovery() as replica')).rows[0];
    console.log(`target: us-east4 primary, user ${id.user}`);
    if (id.replica) throw new Error('connected to a replica; refusing');
    await client.query('begin');
    const res = await client.query(sqlText);
    for (const r of [].concat(res)) {
      console.log(`${r.command}: ${r.rowCount} row(s)`);
      if (r.rows && r.rows.length) console.log(JSON.stringify(r.rows.slice(0, 50), null, 1));
    }
    await client.query(apply ? 'commit' : 'rollback');
    console.log(apply ? 'COMMITTED' : 'ROLLED BACK (dry run; pass --apply to commit)');
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  } finally {
    await client.end();
    connector.close();
  }
  process.exit(0);
})().catch((e) => {
  console.error('ERROR', e.code || '', e.message);
  process.exit(1);
});
