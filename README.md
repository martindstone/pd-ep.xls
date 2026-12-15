# Rota Builder (web)

A browser-only version of `rota_template_v2/build_pagerduty.py`: upload the rota workbook, check
and fix it, and build the PagerDuty schedules and escalation policy. There is no backend.
PagerDuty's REST API allows cross-origin calls, so the page talks to `api.pagerduty.com` directly
with the key the user types in.

## Steps in the page

1. **Connect**: paste a PagerDuty REST API key. The page calls `GET /users?limit=1` to show which
   account it belongs to, then loads all users. The key stays in memory, or in the tab's
   session storage if "remember" is ticked.
2. **Workbook**: drop the `.xlsx` made by `build_template.py`. It is read in the browser.
3. **Check & fix**: the same checks as the Python builder, plus stakeholder users and a coverage
   summary per level (gaps over the next 28 days, and gaps caused by leave). Missing or wrong
   emails can be filled from PagerDuty matches, then "Download the fixed workbook" saves them.
4. **Build**: choose where to build, preview the plan (a dry run), then apply. After applying,
   PagerDuty's computed shifts are compared with the workbook.
   - **Create a new escalation policy**: a new policy and one new schedule per level, named
     `<policy> <level>`. Nothing is reused. If the policy name or a schedule name is already
     taken, it stops and says so.
   - **Update an existing escalation policy**: the policy and the schedules its rules point at
     are updated in place. Each level gets the schedule this tool made for it before (found by
     the level in the schedule's description). Otherwise it gets the v3 schedule at the same
     position in the policy, and if there's none, a new schedule.
     - **Taking over:** a policy or schedule this tool didn't make is taken over. Its rules or
       rotations are replaced, and past shifts on replaced rotations are lost. These are listed
       as warnings, and building needs an "I understand" tick.
     - **Removed from the policy:** targets the workbook no longer uses. Schedules this tool made
       are deleted after the policy stops using them. Anything else (other schedules, old v2
       schedules, users) is left in PagerDuty.
   - If a policy with the rota's name that this tool made already exists, the page starts on
     "update existing" with that policy selected.

## Commands

```bash
npm install
npm run dev        # http://localhost:5173, with a dev-only "continue offline" button
npm test           # parity tests against the Python builder, and workbook write-back tests
npm run build      # static files in dist/; host them anywhere
```

The built page has a Content Security Policy that allows network calls only to
`https://api.pagerduty.com`.

## How it stays in step with the Python builder

- `src/lib` is a port of `build_pagerduty.py` and the matching in `refresh_users.py`. It uses the
  same rules, the same error texts and the same rotation, override and verify logic. One thing
  differs: which policy and schedules it writes to. The Python finds schedules by the rota's
  name; the app uses the policy chosen in the Build step.
- `test/make_fixtures.py` runs the Python builder on the test workbooks with a fixed clock and
  records its results. `test/parity.test.ts` checks that the TypeScript computes the same things:
  - problems
  - rotations
  - expected shifts, including across DST changes
  - leave overrides and gaps
  - name matches

  After changing either builder, run `python3 test/make_fixtures.py` and then `npm test`.
- `test/e2e.ts` runs the engine against a real account from the command line:

  ```bash
  PAGERDUTY_API_TOKEN=... npx vite-node test/e2e.ts -- Rota.xlsx (--new NAME | --policy ID) [--apply] [--yes] [--skip-unmatched]
  ```

## Workbook handling notes

- **Cell comments:** openpyxl saves them in a layout ExcelJS can't open, so `normalizeComments`
  rewrites those parts on load.
- **Dates and times:** saving writes exact date and time serial numbers, because ExcelJS's own
  conversion turns 17:00 into 16.99999999997.
- **Dropdowns:** saving copies each tab's original dropdown rules back. ExcelJS writes them with
  overlapping ranges, which Excel can report as damage.
