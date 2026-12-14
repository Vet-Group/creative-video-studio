import { open, unlink } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { withTransaction } from '@cvs/core/ledger';
import { ERP_PERSONAL_USER, ERP_PERSONAL_WORKSPACE } from '@cvs/db';
import { newPat } from '../src/lib/agent-access';
import { pool } from '../src/lib/auth';

const { values } = parseArgs({
  options: { out: { type: 'string' }, rotate: { type: 'boolean' }, add: { type: 'boolean' }, label: { type: 'string' }, revoke: { type: 'string' } },
});
const email = 'erp-personal-video@service.invalid';
const name = 'ERP Personal Video';

async function provision() {
  if (values.revoke) {
    if (values.out || values.rotate || values.add || values.label || !/^[A-Za-z0-9]{12}$/.test(values.revoke)) throw new Error('Use --revoke with one PAT ID');
    await pool.query(
      `update api_tokens set revoked_at = coalesce(revoked_at, now())
        where id = $1 and user_id = $2 and workspace_id = $3 and kind = 'pat'`,
      [values.revoke, ERP_PERSONAL_USER, ERP_PERSONAL_WORKSPACE],
    );
    return;
  }
  if (!values.out) throw new Error('Use --out with a new private credential file');
  if (values.label !== undefined && !/^[A-Za-z0-9 ._-]{1,40}$/.test(values.label)) throw new Error('Use --label with up to 40 letters, digits, spaces, dots, dashes or underscores');
  const tokenName = values.label ? `${name} (${values.label})` : name;
  const output = await open(values.out, 'wx', 0o600);
  const pat = newPat();
  try {
    await withTransaction(pool, async (tx) => {
      await tx.query('select pg_advisory_xact_lock(hashtext($1))', [ERP_PERSONAL_WORKSPACE]);
      await tx.query('insert into workspaces (id, name) values ($1, $2) on conflict (id) do nothing', [ERP_PERSONAL_WORKSPACE, name]);
      await tx.query(
        `insert into users (id, email, name, role) values ($1, $2, $3, 'member') on conflict (id) do nothing`,
        [ERP_PERSONAL_USER, email, name],
      );
      const { rows } = await tx.query(
        `select exists (select 1 from users where id = $1 and email = $2 and role = 'member' and not system and not banned and not must_change_password)
             and exists (select 1 from workspaces where id = $3 and name = $4 and disabled_at is null)
             and not exists (select 1 from accounts where user_id = $1)
             and not exists (select 1 from sessions where user_id = $1)
             and not exists (select 1 from workspace_members where user_id = $1 and (workspace_id <> $3 or role <> 'member'))
             and not exists (select 1 from workspace_members where workspace_id = $3 and user_id <> $1) as isolated`,
        [ERP_PERSONAL_USER, email, ERP_PERSONAL_WORKSPACE, name],
      );
      if (rows[0]?.isolated !== true) throw new Error('Reserved Video workspace or account has conflicting settings');
      await tx.query(
        `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'member') on conflict do nothing`,
        [ERP_PERSONAL_WORKSPACE, ERP_PERSONAL_USER],
      );
      const active = await tx.query(
        `select 1 from api_tokens where user_id = $1 and workspace_id = $2 and revoked_at is null
           and (expires_at is null or expires_at > now()) limit 1`,
        [ERP_PERSONAL_USER, ERP_PERSONAL_WORKSPACE],
      );
      if (active.rowCount && !values.rotate && !values.add) throw new Error('A credential already exists. Use --rotate to make a replacement or --add for another ERP environment');
      await tx.query(
        `insert into api_tokens (id, user_id, workspace_id, kind, name, secret_hash)
         values ($1, $2, $3, 'pat', $4, $5)`,
        [pat.id, ERP_PERSONAL_USER, ERP_PERSONAL_WORKSPACE, tokenName, pat.hash],
      );
      await output.writeFile(`VIDEO_PERSONAL_API_TOKEN=${pat.token}\n`);
    });
  } catch (error) {
    await output.close();
    await unlink(values.out);
    throw error;
  }
  await output.close();
  console.log(`CVS_ERP_PERSONAL_TOKEN_ID=${pat.id}`);
}

try {
  await provision();
} finally {
  await pool.end();
}
