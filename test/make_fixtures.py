"""Builds the test workbooks in test/fixtures and records what build_pagerduty.py computes for
each one (test/fixtures/<name>.expected.json). The TypeScript tests must compute the same.

Usage: python3 test/make_fixtures.py     (from rota-builder-web/)

The clock is fixed at NOW so results don't depend on when this runs.
"""
import datetime as dt
import json
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
V2 = os.path.normpath(os.path.join(HERE, '..', '..', 'rota_template_v2'))
OUT = os.path.join(HERE, 'fixtures')
NOW = dt.datetime(2026, 12, 15, 12, 0, tzinfo=dt.timezone.utc)
sys.path.insert(0, V2)

import build_pagerduty as bp  # noqa: E402
import refresh_users as ru  # noqa: E402
from openpyxl import load_workbook  # noqa: E402


class _SameAsDatetime(type):
    def __instancecheck__(cls, obj):  # openpyxl's plain datetimes still count as datetimes
        return isinstance(obj, dt.datetime)


class FixedDateTime(dt.datetime, metaclass=_SameAsDatetime):
    @classmethod
    def now(cls, tz=None):
        return NOW if tz else NOW.replace(tzinfo=None)


class FixedDT:  # stands in for the datetime module inside build_pagerduty
    def __getattr__(self, k):
        return FixedDateTime if k == 'datetime' else getattr(dt, k)


bp.dt = FixedDT()


def put(ws, row, values):
    hdr = [c.value for c in ws[1]]
    for k, v in values.items():
        ws.cell(row, hdr.index(k) + 1).value = v


def make_turns(path, users_from):
    """A rota made from a blank workbook that uses every feature: take turns (incl. a 24h
    shift), a 2-week pattern, someone on two rows, leave with and without cover."""
    if os.path.exists(path):
        os.remove(path)  # a generated fixture; --blank won't overwrite
    subprocess.run([sys.executable, os.path.join(V2, 'build_template.py'), '--blank', path], check=True,
                   stdout=subprocess.DEVNULL)
    wb = load_workbook(path)
    wb['0 Read Me']['B4'] = 'Turns Test'
    d = dt.datetime
    pa = wb['2 Patterns']
    allY = {f'w1_{x}': 'Y' for x in bp.DAY_NAMES}
    put(pa, 2, {'pattern': 'DAILY', 'cycle_start': d(2026, 11, 9), 'cycle_weeks': 1, **allY})
    put(pa, 3, {'pattern': 'MON-FRI', 'cycle_start': d(2026, 11, 9), 'cycle_weeks': 1,
                **{f'w1_{x}': 'Y' for x in bp.DAY_NAMES[:5]}})
    put(pa, 4, {'pattern': 'ALT', 'cycle_start': d(2026, 11, 16), 'cycle_weeks': 2,
                **{f'w1_{x}': 'Y' for x in bp.DAY_NAMES[:3]}, **{f'w2_{x}': 'Y' for x in bp.DAY_NAMES[3:]}})
    sh = wb['1 Shifts']
    t = dt.time
    put(sh, 2, {'shift_id': 'OPS-24', 'site': 'NY', 'time_zone': 'America/New_York', 'start': t(9), 'end': t(9),
                'pattern': 'DAILY', 'mode': 'take turns', 'shifts_per_turn': 7})
    put(sh, 3, {'shift_id': 'BIZ-SG', 'site': 'SG', 'time_zone': 'Asia/Singapore', 'start': t(9), 'end': t(17),
                'pattern': 'MON-FRI', 'mode': 'take turns', 'shifts_per_turn': 2})
    put(sh, 4, {'shift_id': 'MGR-UK', 'site': 'UK', 'time_zone': 'Europe/London', 'start': t(9), 'end': t(17, 30),
                'pattern': 'MON-FRI'})
    put(sh, 5, {'shift_id': 'ALT-MX', 'site': 'MX', 'time_zone': 'America/Mexico_City', 'start': t(20), 'end': t(8),
                'pattern': 'ALT', 'mode': 'together'})
    src = load_workbook(users_from)
    email = {src['3 People'].cell(r, 1).value: src['3 People'].cell(r, 2).value
             for r in range(2, src['3 People'].max_row + 1) if src['3 People'].cell(r, 1).value}
    people = [
        ('Camille Bugtong', 'OPS-24', 'L1'), ('Ren Sevilla', 'OPS-24', 'L1'), ('Jomer Pamo', 'OPS-24', 'L1'),
        ('Mark Velches', 'BIZ-SG', 'L1'), ('Aristotle Roson', 'BIZ-SG', 'L1'),
        ('Lara Denise De Castro', 'BIZ-SG', 'L1'), ('Lara Denise De Castro', 'MGR-UK', 'L2'),
        ('Dianne Joy Caderma', 'ALT-MX', 'L2'), ('Valente Gallegos', 'ALT-MX', 'L3'),
    ]
    pe = wb['3 People']
    for i, (n, s, lvl) in enumerate(people):
        put(pe, 2 + i, {'name': n, 'email': email[n], 'shift_id': s, 'level': lvl})
    lv = wb['4 Leave']
    put(lv, 2, {'name': 'Camille Bugtong', 'from': d(2026, 12, 16), 'to': d(2026, 12, 18), 'type': 'AL',
                'cover_by': 'Ren Sevilla'})
    put(lv, 3, {'name': 'Lara Denise De Castro', 'from': d(2026, 12, 21), 'to': d(2026, 12, 23), 'type': 'TR'})
    put(lv, 4, {'name': 'Valente Gallegos', 'from': d(2026, 12, 14), 'to': d(2026, 12, 17), 'type': 'AL'})
    put(lv, 5, {'name': 'Jomer Pamo', 'from': d(2026, 12, 1), 'to': d(2026, 12, 3), 'type': 'AL'})  # over
    put(lv, 6, {'name': 'Ren Sevilla', 'from': d(2026, 12, 20), 'to': d(2026, 12, 20), 'notes': 'EXAMPLE row'})
    us, su = wb['Users'], src['Users']
    for r in range(1, su.max_row + 1):
        for c in range(1, 8):
            us.cell(r, c).value = su.cell(r, c).value
    wb.save(path)


def make_errors(path, base):
    """A copy of the Wintel workbook with one of each kind of mistake."""
    shutil.copy(base, path)
    wb = load_workbook(path)
    pe = wb['3 People']
    pe.cell(2, 4).value = 'L9'                               # level not on Lists
    pe.cell(3, 2).value = 'nobody@example.com'              # not in PagerDuty
    pe.cell(4, 2).value = None                              # email missing
    pe.cell(5, 3).value = 'NO-SUCH-SHIFT'                   # unknown shift
    sh = wb['1 Shifts']
    sh.cell(2, 3).value = 'Mars/Olympus'                     # zone not on Lists
    sh.cell(3, 7).value = 'take turns'                       # take turns on a 2-week pattern, no spt
    lists = wb['Lists']
    lists.cell(4, 8).value = lists.cell(2, 8).value          # duplicate level
    lv = wb['4 Leave']
    lv.cell(2, 6).value = None
    lv.cell(2, 1).value = 'Someone Else'                     # not on 3 People
    lv.cell(2, 2).value = dt.datetime(2026, 12, 20)
    lv.cell(2, 3).value = dt.datetime(2026, 12, 21)
    wb.save(path)


def dump(path):
    rota, errors, warnings = bp.load_rota(path)
    out = {'errors': errors, 'warnings': warnings}
    # like --skip-unmatched: people with no PagerDuty match are left out, the rest is planned
    rest = [e for e in errors if not (e.startswith('3 People') and ('email missing' in e or 'not in PagerDuty' in e))]
    if rest:
        return out
    desired = bp.desired_state(rota, NOW.date())
    out['desired'] = {lvl: [{k: ev[k] for k in ('name', 'recurrence', 'start', 'end', 'tz', 'members',
                                                 'member_names', 'shifts_per_turn', 'period_days')}
                            for ev in evs] for lvl, evs in desired.items()}
    out['schedule_tz'] = {lvl: bp.schedule_tz(rota, lvl) for lvl in rota['levels']}
    windows = [(NOW.replace(minute=0) + dt.timedelta(hours=1), 28),
               (dt.datetime(2027, 3, 8, tzinfo=dt.timezone.utc), 28)]  # both DST changes
    out['expected'] = {}
    for lvl in rota['levels']:
        for since, days in windows:
            shifts = bp.expected_shifts(rota, lvl, since, since + dt.timedelta(days=days))
            out['expected'][f'{lvl}|{bp.iso(since)}|{days}'] = sorted('|'.join(s) for s in shifts)
    out['overrides'] = {lvl: [{'row': o['row'], 'event': o['event'], 'start': bp.iso(o['start']),
                               'end': bp.iso(o['end']), 'in_progress': o['in_progress'],
                               'overridden': o['overridden'], 'overriding': o['overriding']}
                              for o in bp.desired_overrides(rota, lvl, desired[lvl], {}, NOW)]
                        for lvl in rota['levels']}
    out['leave_gaps'] = {lvl: [[bp.iso(a), bp.iso(b)] for a, b in bp.leave_gaps(rota, lvl)]
                         for lvl in rota['levels']}
    wb = load_workbook(path)
    users = [[u.get('ID'), u.get('Name') or '', u.get('Email') or '']
             for u in bp.read_tab(wb, 'Users') if u.get('ID')]
    out['matches'] = {}
    for p in rota['people']:
        u, how = ru.match_user(p['name'], users)
        out['matches'][p['name']] = u[0] if u else sorted(c[0] for c in how)
    return out


def main():
    os.makedirs(OUT, exist_ok=True)
    wintel = os.path.join(V2, 'Wintel_Rota.xlsx')
    shutil.copy(wintel, os.path.join(OUT, 'wintel.xlsx'))
    patv2 = '/private/tmp/claude-502/s/442177287042/scratchpad/patv2/v2_filled.xlsx'
    if os.path.exists(patv2) and not os.path.exists(os.path.join(OUT, 'patv2.xlsx')):
        shutil.copy(patv2, os.path.join(OUT, 'patv2.xlsx'))
    make_turns(os.path.join(OUT, 'turns.xlsx'), wintel)
    make_errors(os.path.join(OUT, 'errors.xlsx'), wintel)
    for name in ('wintel', 'patv2', 'turns', 'errors', 'newrota'):
        p = os.path.join(OUT, name + '.xlsx')
        if not os.path.exists(p):
            continue
        res = dump(p)
        with open(os.path.join(OUT, name + '.expected.json'), 'w') as f:
            json.dump(res, f, indent=1, default=str)
        print(f"{name}: {len(res['errors'])} errors, {len(res['warnings'])} warnings, "
              f"{sum(len(v) for v in res.get('desired', {}).values())} events")


if __name__ == '__main__':
    main()
