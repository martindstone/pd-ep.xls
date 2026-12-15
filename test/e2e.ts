// Runs the app's engine against a real PagerDuty account from the command line, the same way the
// page does: live users, checks, build (dry run unless --apply), then verify after --apply.
//
//   PAGERDUTY_API_TOKEN=... npx vite-node test/e2e.ts -- <workbook.xlsx> (--new NAME | --policy ID) [--apply] [--yes] [--skip-unmatched]
// --new builds a new policy with new schedules; --policy updates that policy and its schedules.
// --yes is needed with --apply when the target has warnings (taking over, deleting).
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { PD, connect, fetchUsers } from '../src/lib/pd';
import { loadWorkbook } from '../src/lib/workbook';
import { analyse } from '../src/lib/checks';
import { build, buildLevels, resolveTarget, verify } from '../src/lib/sync';

async function main() {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const file = args.find((a) => a.endsWith('.xlsx'));
  const apply = args.includes('--apply');
  const skip = args.includes('--skip-unmatched');
  const flag = (f: string) => (args.indexOf(f) >= 0 ? args[args.indexOf(f) + 1] : null);
  const newName = flag('--new'), policyId = flag('--policy');
  const token = (process.env.PAGERDUTY_API_TOKEN ?? '').trim();
  if (!file || !token || !(newName || policyId)) {
    throw new Error('usage: PAGERDUTY_API_TOKEN=... vite-node test/e2e.ts -- <workbook.xlsx> (--new NAME | --policy ID) [--apply] [--yes]');
  }

  const account = await connect(token);
  console.log(`connected to ${account.subdomain} (${account.totalUsers} users)`);
  const users = await fetchUsers(new PD(token));
  const book = await loadWorkbook(readFileSync(file), basename(file));
  const a = analyse(book, users);
  for (const w of a.warnings) console.log('warning:', w);
  if (a.unmatched.length && skip) console.log(`warning: --skip-unmatched: leaving out ${a.unmatched.length} people with no PagerDuty match`);
  const problems = [...a.blocking, ...(skip ? [] : a.unmatched)];
  if (problems.length) {
    console.log(`\n${problems.length} problem(s):`);
    for (const e of problems) console.log('  ' + e);
    process.exit(1);
  }
  const pd = new PD(token, !apply);
  const target = await resolveTarget(pd, buildLevels(a.rota),
    newName ? { kind: 'new', name: newName } : { kind: 'existing', id: policyId! });
  console.log(`\ntarget: policy "${target.policy.name}" ${target.policy.id ?? '(new)'}`);
  for (const l of target.levels) {
    console.log(`  ${l.level}: ${l.schedule ? `${l.schedule.managed ? 'update' : 'TAKE OVER'} ${l.schedule.name} (${l.schedule.id})` : `new ${l.newName}`}`);
  }
  for (const u of target.unlinked) console.log(`  unlink ${u.kind} ${u.name} (${u.id})${u.kind === 'schedule' && u.managed ? ' -> delete' : ''}`);
  for (const w of target.warnings) console.log('  WARNING: ' + w);
  for (const b of target.blockers) console.log('  BLOCKED: ' + b);
  if (target.blockers.length) process.exit(1);
  if (apply && target.warnings.length && !args.includes('--yes')) {
    console.log('\nnot applied: the warnings above need --yes');
    process.exit(1);
  }
  console.log(`\n${apply ? 'APPLYING' : 'PLAN (dry run, nothing written)'}: rota "${a.rota.name}"\n`);
  const res = await build(pd, a.rota, { delay: 30, target, source: basename(file) }, (kind, text) => {
    if (kind === 'heading') console.log(text);
    else if (kind === 'warn') console.log('warning: ' + text);
    else if (kind === 'info' || kind === 'ok') console.log(text);
    else console.log('  ' + text);
  });
  if (apply) {
    console.log('\nverify (next 28 days):');
    for (const r of await verify(pd, a.rota, res.schedIds, 28)) {
      console.log(`  ${r.level}: ${!r.missing.length && !r.unexpected.length ? 'OK' : 'MISMATCH'} (${r.expected} expected, `
        + `${r.missing.length} missing, ${r.unexpected.length} unexpected)`);
      for (const m of r.missing.slice(0, 5)) console.log('    missing   ' + m);
      for (const u of r.unexpected.slice(0, 5)) console.log('    unexpected ' + u);
    }
    console.log(`policy: ${res.policyId}`);
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
