// Making PagerDuty match the workbook. Rotation, override and verify logic is a port of
// build_pagerduty.py. Which policy and schedules to write to differs: the app builds either a new
// policy with new schedules, or into an existing policy and the schedules it uses (resolveTarget).
// With pd.dryRun nothing is written and the log is the plan.
import { DateTime } from 'luxon';
import type { PD } from './pd';
import type { Rota } from './rota';
import {
  type DesiredEvent, desiredOverrides, desiredState, eventBody, expectedShifts, leaveGaps, overrideMatches,
  sameEvent, scheduleTz,
} from './plan';
import { iso, parseISO } from './time';

export const MANAGED_TAG = '[managed by rota builder]';

export type LogKind = 'info' | 'keep' | 'create' | 'update' | 'delete' | 'warn' | 'ok' | 'error' | 'heading';
export type Log = (kind: LogKind, text: string) => void;

/** "new": a new policy and new schedules, nothing reused. "existing": that policy and the
 * schedules its rules point at are updated in place (taken over if this tool didn't make them). */
export type PolicyTarget = { kind: 'new'; name: string } | { kind: 'existing'; id: string };

export interface ScheduleRef { id: string; name: string; managed: boolean }

/** What a build will write to, worked out before anything is written. */
export interface BuildTarget {
  policy: { id: string | null; name: string; managed: boolean; ruleCount: number };
  /** One per level that has people, in escalation order. schedule null = a new schedule called newName. */
  levels: { level: string; schedule: ScheduleRef | null; newName: string }[];
  /** Policy targets the workbook doesn't use. Managed schedules among them are deleted; the rest are left in PagerDuty. */
  unlinked: { id: string; name: string; kind: 'schedule' | 'old schedule' | 'user' | 'other'; managed: boolean }[];
  /** Things that can't be undone: shown before building, and need the user's OK. */
  warnings: string[];
  /** Reasons the build can't go ahead as chosen. */
  blockers: string[];
}

export interface BuildOptions {
  delay: number;      // minutes between levels
  target: BuildTarget;
  source: string;     // workbook file name, written into descriptions
}

export async function findByName(pd: PD, path: string, key: string, name: string, ignoreCase = false): Promise<any[]> {
  const items = await pd.listAll(`${path}?query=${encodeURIComponent(name)}`, key);
  const same = (a: string) => (ignoreCase ? a.toLowerCase() === name.toLowerCase() : a === name);
  return items.filter((x) => same(nameOf(x)));
}

/** Policies list their name as "name"; v3 schedules only as "summary". */
export const nameOf = (x: any): string => String(x.name ?? x.summary ?? '');

export function scheduleDescription(rotaName: string, level: string, source: string): string {
  return `${MANAGED_TAG} Rota "${rotaName}", level ${level}. Built from ${source}. Edit the workbook, not PagerDuty.`;
}

const isManaged = (desc: string | null | undefined) => (desc ?? '').includes(MANAGED_TAG);
/** The level a managed schedule was built for, from its description. */
const levelOf = (desc: string | null | undefined) => /\[managed by rota builder\] Rota ".*", level (.+?)\. Built from /.exec(desc ?? '')?.[1] ?? null;

export async function resolveTarget(pd: PD, levels: string[], target: PolicyTarget): Promise<BuildTarget> {
  const warnings: string[] = [];
  const blockers: string[] = [];
  if (target.kind === 'new') {
    const name = target.name.trim();
    if (!name) blockers.push('Give the new policy a name.');
    else {
      // PagerDuty treats names that differ only in case as taken.
      const taken = await findByName(pd, 'escalation_policies', 'escalation_policies', name, true);
      if (taken.length) blockers.push(`A policy named "${nameOf(taken[0])}" already exists. Choose another name, or use the existing policy.`);
    }
    const out: BuildTarget['levels'] = [];
    for (const level of levels) {
      const newName = `${name} ${level}`;
      const taken = name ? await findByName(pd, 'v3/schedules', 'schedules', newName, true) : [];
      if (taken.length) blockers.push(`A schedule named "${nameOf(taken[0])}" already exists. Choose another policy name, or use the existing policy.`);
      out.push({ level, schedule: null, newName });
    }
    return { policy: { id: null, name, managed: true, ruleCount: 0 }, levels: out, unlinked: [], warnings, blockers };
  }

  const ep = (await pd.get(`escalation_policies/${target.id}`)).escalation_policy;
  const managed = isManaged(ep.description);
  const rules: any[] = ep.escalation_rules ?? [];
  // the v3 schedules the policy uses, in rule order (one per rule only when the rule has just that target)
  const slots: { rule: number; ref: ScheduleRef; level: string | null }[] = [];
  const others: BuildTarget['unlinked'] = [];
  for (const [i, r] of rules.entries()) {
    const ts: any[] = r.targets ?? [];
    for (const t of ts) {
      if (t.type === 'schedule_v3_reference' && ts.length === 1) {
        const d = (await pd.get(`v3/schedules/${t.id}`, { ok404: true }))?.schedule;
        if (!d) continue;
        slots.push({ rule: i, ref: { id: t.id, name: d.name, managed: isManaged(d.description) }, level: isManaged(d.description) ? levelOf(d.description) : null });
      } else if (t.type === 'schedule_v3_reference') {
        const d = (await pd.get(`v3/schedules/${t.id}`, { ok404: true }))?.schedule;
        others.push({ id: t.id, name: d?.name ?? t.summary ?? t.id, kind: 'schedule', managed: isManaged(d?.description) });
      } else {
        const kind = t.type === 'schedule_reference' ? 'old schedule' : t.type === 'user_reference' ? 'user' : 'other';
        others.push({ id: t.id, name: t.summary ?? t.id, kind, managed: false });
      }
    }
  }
  // A schedule this tool made for a level goes back to that level; the other levels take the
  // schedule at their position in the policy; whatever is left over gets a new schedule.
  const used = new Set<string>();
  const assigned = new Map<string, ScheduleRef>();
  for (const lvl of levels) {
    const s = slots.find((x) => x.level === lvl && !used.has(x.ref.id));
    if (s) { assigned.set(lvl, s.ref); used.add(s.ref.id); }
  }
  levels.forEach((lvl, i) => {
    if (assigned.has(lvl)) return;
    const s = slots.find((x) => x.rule === i && !used.has(x.ref.id) && !(x.ref.managed && x.level && levels.includes(x.level)));
    if (s) { assigned.set(lvl, s.ref); used.add(s.ref.id); }
  });
  const unlinked = [...slots.filter((s) => !used.has(s.ref.id)).map((s) => ({ ...s.ref, kind: 'schedule' as const })), ...others];
  const out = levels.map((level) => ({ level, schedule: assigned.get(level) ?? null, newName: `${ep.name} ${level}` }));

  if (!managed && rules.length) {
    warnings.push(`Policy "${ep.name}" wasn't made by this tool. Its ${rules.length} escalation rule(s) will be replaced by the workbook's levels.`);
  }
  for (const l of out) {
    if (l.schedule && !l.schedule.managed) {
      warnings.push(`Schedule "${l.schedule.name}" (${l.schedule.id}) wasn't made by this tool. It will be taken over for ${l.level}: its rotations are replaced, and their past shifts are lost.`);
    }
  }
  for (const u of unlinked) {
    if (u.kind === 'schedule' && u.managed) warnings.push(`Schedule "${u.name}" (${u.id}) is no longer needed and will be deleted.`);
  }
  const taken = new Set(out.filter((l) => l.schedule).map((l) => l.schedule!.name));
  for (const l of out) {
    if (!l.schedule && (taken.has(l.newName) || (await findByName(pd, 'v3/schedules', 'schedules', l.newName, true)).length)) {
      blockers.push(`${l.level} needs a new schedule, but one named "${l.newName}" already exists outside this policy. Rename or delete it, or add it to the policy.`);
    }
  }
  return { policy: { id: ep.id, name: ep.name, managed, ruleCount: rules.length }, levels: out, unlinked, warnings, blockers };
}

const nowISO = () => iso(DateTime.utc());

export async function syncSchedule(pd: PD, existing: ScheduleRef | null, newName: string, rotaName: string,
  level: string, tz: string, desired: DesiredEvent[], source: string, log: Log,
): Promise<{ schedId: string | null; rotIds: Record<string, string | null> }> {
  const description = scheduleDescription(rotaName, level, source);
  let schedId: string | null = null;
  let rotations: any[] = [];
  if (existing) {
    schedId = existing.id;
    const detail = (await pd.get(`v3/schedules/${schedId}`)).schedule;
    rotations = await pd.listAll(`v3/schedules/${schedId}/rotations`, 'rotations');
    log('heading', `${level}: schedule "${detail.name}" (${schedId})${existing.managed ? '' : ', TAKEN OVER'}: ${rotations.length} rotation(s)`);
    if ((detail.description ?? '') !== description || detail.time_zone !== tz) {
      log('update', 'update schedule description/time zone');
      await pd.write('PUT', `v3/schedules/${schedId}`, { schedule: { name: detail.name, time_zone: tz, description } });
    }
  } else {
    log('heading', `${level}: schedule "${newName}" will be CREATED (time zone ${tz})`);
    const res = await pd.write('POST', 'v3/schedules', { schedule: { name: newName, time_zone: tz, description } });
    schedId = res ? res.schedule.id : null;
  }

  const now = nowISO();
  const want = new Map<number, DesiredEvent>(desired.map((ev, i) => [i, ev]));
  const keep = new Set<number>();
  const drop: [any, any[]][] = [];
  const rotIds: Record<string, string | null> = {};
  for (const rot of rotations) {
    const active = (rot.events ?? []).filter((e: any) => !e.effective_until || e.effective_until > now);
    let hit: number | null = null;
    if (active.length === 1) {
      for (const [k, ev] of want) if (!keep.has(k) && sameEvent(ev, active[0])) { hit = k; break; }
    }
    if (hit !== null) {
      keep.add(hit);
      rotIds[want.get(hit)!.name] = rot.id;
      log('keep', `keep    ${active[0].name}`);
    } else {
      drop.push([rot, active]);
    }
  }
  for (const [rot, active] of drop) {
    const label = active.map((e: any) => e.name).join(', ') || '(no active events)';
    log('delete', `delete  rotation ${rot.id}: ${label}`);
    if (!pd.dryRun) {
      // overrides are orphaned (and undeletable) if the rotation goes first
      const until = iso(DateTime.utc().plus({ days: 730 }));
      const ovs = (await pd.get(`v3/schedules/${schedId}/overrides?since=${now}&until=${until}`)).overrides ?? [];
      for (const ov of ovs) {
        if (ov.rotation_id === rot.id) await pd.write('DELETE', `v3/schedules/${schedId}/overrides/${ov.id}`, undefined, { ok404: true });
      }
      await pd.write('DELETE', `v3/schedules/${schedId}/rotations/${rot.id}`, undefined, { ok404: true });
    }
  }
  for (const [k, ev] of want) {
    if (keep.has(k)) continue;
    log('create', `create  ${ev.name}: ${ev.recurrence[0]} ${ev.start} (${ev.tz}) members: ${ev.memberNames.join(', ')}`);
    if (pd.dryRun) { rotIds[ev.name] = null; continue; }
    const rotId = (await pd.write('POST', `v3/schedules/${schedId}/rotations`, {})).rotation.id;
    await pd.write('POST', `v3/schedules/${schedId}/rotations/${rotId}/events`, { event: eventBody(ev, nowISO()) });
    rotIds[ev.name] = rotId;
  }
  return { schedId, rotIds };
}

export async function syncOverrides(pd: PD, schedId: string | null, level: string, rota: Rota, events: DesiredEvent[],
  rotIds: Record<string, string | null>, log: Log): Promise<void> {
  const now = DateTime.utc().startOf('second');
  const wanted = desiredOverrides(rota, level, events, rotIds, now);
  let existing: any[] = [];
  if (schedId) {
    // since=now leaves out overrides already under way, so look back and drop the finished ones
    const since = iso(now.minus({ days: 3 })), until = iso(now.plus({ days: 730 }));
    existing = ((await pd.get(`v3/schedules/${schedId}/overrides?since=${since}&until=${until}`)).overrides ?? [])
      .filter((h: any) => parseISO(h.end_time) > now);
  }
  const names = new Map(rota.people.map((p) => [p.userId, p.name]));
  const eventByRot = new Map(Object.entries(rotIds).filter(([, v]) => v).map(([k, v]) => [v, k]));
  const matched = new Set<string>();
  const todo = [];
  for (const w of wanted) {
    const hit = existing.find((h) => !matched.has(h.id) && overrideMatches(w, h));
    if (hit) matched.add(hit.id);
    else todo.push(w);
  }
  const stale = existing.filter((h) => !matched.has(h.id));
  if (!wanted.length && !existing.length) return;
  log('info', `leave overrides: ${wanted.length - todo.length} keep, ${todo.length} create, ${stale.length} delete`);
  for (const h of stale) {
    const ov = h.overriding_member ?? {};
    const who = ov.type === 'user_member' ? (names.get(ov.user_id) ?? ov.user_id) : 'nobody';
    log('delete', `delete  override ${h.start_time} -> ${h.end_time} on ${eventByRot.get(h.rotation_id) ?? h.rotation_id}: `
      + `${names.get((h.overridden_member ?? {}).user_id) ?? '?'} -> ${who} (not on 4 Leave)`);
    await pd.write('DELETE', `v3/schedules/${schedId}/overrides/${h.id}`, undefined, { ok404: true });
  }
  for (const w of todo) {
    log('create', `create  override ${iso(w.start)} -> ${iso(w.end)} on ${w.event}: ${w.overriddenName} -> ${w.overridingName} (4 Leave row ${w.row})`);
  }
  if (todo.length && !pd.dryRun) {
    await pd.write('POST', `v3/schedules/${schedId}/overrides`, {
      overrides: todo.map((w) => ({
        rotation_id: w.rotationId, start_time: iso(w.start), end_time: iso(w.end),
        overridden_member: { type: 'user_member', user_id: w.overridden },
        overriding_member: w.overriding ? { type: 'user_member', user_id: w.overriding } : { type: 'empty_member' },
      })),
    });
  }
}

export async function syncPolicy(pd: PD, target: BuildTarget, schedIds: [string, string | null][], delay: number,
  source: string, log: Log): Promise<string | null> {
  const description = `${MANAGED_TAG} Built from ${source}. Edit the workbook, not PagerDuty.`;
  const rules = schedIds.filter(([, sid]) => sid).map(([, sid]) => ({
    escalation_delay_in_minutes: delay, targets: [{ id: sid, type: 'schedule_v3_reference' }],
  }));
  const order = schedIds.map(([lvl]) => lvl).join(' -> ');
  const { name, id } = target.policy;
  const body = { escalation_policy: { type: 'escalation_policy', name, description, num_loops: 0, escalation_rules: rules } };
  if (!id) {
    log('create', `escalation policy "${name}" will be CREATED: ${order}, ${delay} min between levels`);
    const res = await pd.write('POST', 'escalation_policies', body);
    return res ? res.escalation_policy.id : null;
  }
  const ep = (await pd.get(`escalation_policies/${id}`)).escalation_policy;
  const current = (ep.escalation_rules ?? []).map((r: any) => [(r.targets ?? []).map((t: any) => t.id), r.escalation_delay_in_minutes]);
  const wanted = rules.map((r) => [r.targets.map((t) => t.id), r.escalation_delay_in_minutes]);
  // In a dry run a schedule that will be created has no id yet, so the rules can't be compared.
  const newSchedule = schedIds.some(([, sid]) => !sid);
  if (!newSchedule && JSON.stringify(current) === JSON.stringify(wanted) && ep.description === description) {
    log('ok', `escalation policy "${name}" (${id}) already correct`);
  } else {
    log('update', `escalation policy "${name}" (${id}) will be UPDATED: ${order}, ${delay} min between levels`);
    await pd.write('PUT', `escalation_policies/${id}`, body);
  }
  return id;
}

/** After the policy stops using them: delete schedules this tool made; say what else was unlinked. */
export async function removeUnlinked(pd: PD, target: BuildTarget, log: Log): Promise<void> {
  for (const u of target.unlinked) {
    if (u.kind === 'schedule' && u.managed) {
      log('delete', `schedule "${u.name}" (${u.id}) will be DELETED: the workbook no longer uses it`);
      try {
        await pd.write('DELETE', `v3/schedules/${u.id}`, undefined, { ok404: true });
      } catch (e) {
        log('warn', `could not delete it (another policy may use it): ${(e as Error).message}`);
      }
    } else {
      log('info', `${u.kind} "${u.name}" (${u.id}) is removed from the policy and left in PagerDuty`);
    }
  }
}

export interface BuildResult { schedIds: [string, string | null][]; policyId: string | null }

export interface VerifyResult { level: string; expected: number; missing: string[]; unexpected: string[] }

export async function verify(pd: PD, rota: Rota, schedIds: [string, string | null][], days: number): Promise<VerifyResult[]> {
  const since = DateTime.utc().startOf('hour').plus({ hours: 1 });
  const until = since.plus({ days });
  const out: VerifyResult[] = [];
  for (const [level, sid] of schedIds) {
    if (!sid) continue;
    // overflow=true: otherwise shifts crossing since/until come back clipped to the window
    const q = `since=${iso(since)}&until=${iso(until)}&overflow=true&include[]=final_schedule`;
    const fs = (await pd.get(`v3/schedules/${sid}?${q}`)).schedule.final_schedule ?? {};
    const got = new Set<string>();
    for (const a of fs.computed_shift_assignments ?? []) {
      const st = parseISO(a.start_time), en = parseISO(a.end_time);
      if (st >= since && en <= until) got.add(`${a.member.user_id}|${iso(st)}|${iso(en)}`);
    }
    const exp = expectedShifts(rota, level, since, until);
    out.push({
      level, expected: exp.size,
      missing: [...exp].filter((x) => !got.has(x)).sort(),
      unexpected: [...got].filter((x) => !exp.has(x)).sort(),
    });
  }
  return out;
}

/** Levels that have someone to build, in order. */
export function buildLevels(rota: Rota): string[] {
  const desired = desiredState(rota);
  return rota.levels.filter((l) => desired[l].length);
}

/** The whole build: schedules per level, leave overrides, the policy, then unused schedules. */
export async function build(pd: PD, rota: Rota, opts: BuildOptions, log: Log): Promise<BuildResult> {
  const { target } = opts;
  if (target.blockers.length) throw new Error(target.blockers.join(' '));
  const desired = desiredState(rota);
  for (const l of rota.levels) {
    if (!desired[l].length) log('warn', `nobody (with a PagerDuty match) is at level ${l}; it is left out of the policy`);
  }
  if (!target.levels.length) throw new Error('nothing to build: no level has anyone with a PagerDuty match');
  const schedIds: [string, string | null][] = [];
  const created: string[] = []; // schedules made by this run, until the policy points at them
  let policyId: string | null;
  try {
    for (const { level, schedule, newName } of target.levels) {
      const { schedId, rotIds } = await syncSchedule(pd, schedule, newName, rota.name, level, scheduleTz(rota, level),
        desired[level], opts.source, log);
      if (!schedule && schedId) created.push(schedId);
      await syncOverrides(pd, schedId, level, rota, desired[level], rotIds, log);
      for (const [gs, ge] of leaveGaps(rota, level, DateTime.utc())) {
        log('warn', `leave leaves ${level} with nobody on call ${iso(gs)} -> ${iso(ge)} (the policy will skip ${level} then)`);
      }
      schedIds.push([level, schedId]);
    }
    policyId = await syncPolicy(pd, target, schedIds, opts.delay, opts.source, log);
  } catch (e) {
    // Nothing uses a schedule this run just made, so take it away again: left behind, it would
    // block a retry ("a schedule named ... already exists") without belonging to any policy.
    for (const id of created) {
      try {
        await pd.write('DELETE', `v3/schedules/${id}`, undefined, { ok404: true });
        log('delete', `removed schedule ${id}, made by this run, because the build stopped`);
      } catch {
        log('error', `could not remove schedule ${id}, made by this run; delete it in PagerDuty before building again`);
      }
    }
    throw e;
  }
  await removeUnlinked(pd, target, log);
  return { schedIds, policyId };
}
