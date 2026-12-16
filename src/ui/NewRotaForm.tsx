import { useEffect, useMemo, useState } from 'react';
import {
  ActionIcon, Alert, Badge, Button, Card, Chip, Group, Loader, Menu, MultiSelect, SegmentedControl, Select, Stack, Text,
  TextInput, Tooltip,
} from '@mantine/core';
import { IconArrowDown, IconArrowUp, IconChevronDown, IconFilePlus, IconPlus, IconTrash } from '@tabler/icons-react';
import { DateTime } from 'luxon';
import { type PDUser, STAKEHOLDER_ROLES } from '../lib/rota';
import {
  DAY_NAMES, type Handoff, type LevelSpec, MAX_LEVELS, type Mode, type NewRotaSpec, PRESETS, type Preset, type ShiftSpec,
  type Weeks, describeShift, fillTemplate, hoursOf, listedZones, presetShifts, specProblems,
} from '../lib/newRota';
import { type Workbook, loadWorkbook } from '../lib/workbook';

// Drafts hold user ids, not users, and a key per row for React.
type ShiftDraft = Omit<ShiftSpec, 'people'> & { key: number; people: string[] };
interface LevelDraft { key: number; name: string; preset: Preset | null; shifts: ShiftDraft[] }

let nextKey = 1;
const draftShifts = (p: Preset, tz: string): ShiftDraft[] =>
  presetShifts(p, tz).map((s) => ({ ...s, key: nextKey++, people: [] }));
const newLevel = (i: number, p: Preset, tz: string): LevelDraft => ({ key: nextKey++, name: `L${i + 1}`, preset: p, shifts: draftShifts(p, tz) });

async function loadTemplate(): Promise<Workbook> {
  const res = await fetch(`${import.meta.env.BASE_URL}blank-template.xlsx`);
  if (!res.ok) throw new Error(`could not load the blank template (HTTP ${res.status})`);
  return loadWorkbook(new Uint8Array(await res.arrayBuffer()), 'blank-template.xlsx');
}

export function NewRotaForm({ users, account, onCreated }: {
  users: PDUser[]; account: string; onCreated: (b: Workbook) => void;
}) {
  const [zones, setZones] = useState<string[] | null>(null);
  const [homeTz, setHomeTz] = useState('Etc/UTC');
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [levels, setLevels] = useState<LevelDraft[]>([]);
  const [busy, setBusy] = useState(false);

  // The template's own time zones go first; read them from the file the workbook is made from.
  useEffect(() => {
    loadTemplate().then((b) => {
      const z = listedZones(b);
      const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const tz = z.includes(local) ? local : z.includes('Etc/UTC') ? 'Etc/UTC' : z[0];
      setZones(z);
      setHomeTz(tz);
      setLevels([newLevel(0, 'follow-sun', tz), newLevel(1, 'one-team', tz)]);
    }).catch((e) => setError(String(e?.message ?? e)));
  }, []);

  const zoneData = useMemo(() => {
    if (!zones) return [];
    const all = (Intl as any).supportedValuesOf?.('timeZone') as string[] | undefined;
    return [{ group: "On the template's Lists tab", items: zones },
      { group: 'Other (added to the Lists tab)', items: (all ?? []).filter((z) => !zones.includes(z)) }];
  }, [zones]);

  const byId = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const userData = useMemo(() => users
    .filter((u) => !STAKEHOLDER_ROLES.has(u.role) && u.email)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((u) => ({ value: u.id, label: `${u.name} <${u.email}>` })), [users]);
  const hidden = users.length - userData.length;

  const spec: NewRotaSpec = {
    name,
    levels: levels.map((l): LevelSpec => ({
      name: l.name,
      shifts: l.shifts.map((s) => ({ ...s, people: s.people.map((id) => byId.get(id)!).filter(Boolean) })),
    })),
  };
  const problems = zones ? specProblems(spec) : [];
  const unlisted = zones ? [...new Set(spec.levels.flatMap((l) => l.shifts.map((s) => s.timeZone)))].filter((z) => !zones.includes(z)) : [];

  const setLevel = (key: number, patch: Partial<LevelDraft>) =>
    setLevels((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const setShift = (lk: number, sk: number, patch: Partial<ShiftDraft>) => setLevels((ls) => ls.map((l) => (l.key !== lk ? l
    : { ...l, preset: null, shifts: l.shifts.map((s) => (s.key === sk ? { ...s, ...patch } : s)) })));

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const book = await loadTemplate();
      fillTemplate(book, spec, { users, account, now: DateTime.local() });
      book.fresh = true;
      onCreated(book);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!zones) {
    return error ? <Alert color="red" title="Could not start">{error}</Alert>
      : <Group mt="md"><Loader size="sm" /><Text size="sm">Loading the blank template…</Text></Group>;
  }

  return (
    <Stack mt="md">
      <Text size="sm" c="dimmed">
        Sketch the shape of the rota: its levels, the shifts in each level and who is on them. Start a level from a
        common shape and change anything. The result is an ordinary rota workbook with your PagerDuty users in it: build
        from it straight away, or download it and refine it in Excel.
      </Text>
      <TextInput label="Rota name" placeholder="e.g. Payments" value={name} onChange={(e) => setName(e.currentTarget.value)}
        description="Also the default name for the escalation policy" maw={420} />

      {levels.map((l, i) => (
        <Card key={l.key} withBorder bg="var(--mantine-color-gray-0)">
          <Stack gap="sm">
            <Group justify="space-between" align="flex-end">
              <Group align="flex-end">
                <TextInput label={i === 0 ? 'Level 1 (paged first)' : `Level ${i + 1}`} w={170} value={l.name}
                  onChange={(e) => setLevel(l.key, { name: e.currentTarget.value })} />
                <Select label="Shape" w={250} data={PRESETS.map((p) => ({ value: p.value, label: p.label }))}
                  placeholder="Custom" value={l.preset} allowDeselect={false}
                  onChange={(v) => v && setLevel(l.key, { preset: v as Preset, shifts: draftShifts(v as Preset, homeTz) })} />
              </Group>
              <Tooltip label="Remove this level">
                <ActionIcon variant="subtle" color="red" disabled={levels.length === 1}
                  onClick={() => setLevels((ls) => ls.filter((x) => x.key !== l.key))}><IconTrash size={18} /></ActionIcon>
              </Tooltip>
            </Group>
            {l.preset && <Text size="xs" c="dimmed">{PRESETS.find((p) => p.value === l.preset)?.about} Choosing a shape replaces this level's shifts.</Text>}

            {l.shifts.map((s) => (
              <ShiftCard key={s.key} s={s} zoneData={zoneData} userData={userData} byId={byId} canRemove={l.shifts.length > 1}
                onChange={(patch) => setShift(l.key, s.key, patch)}
                onRemove={() => setLevel(l.key, { preset: null, shifts: l.shifts.filter((x) => x.key !== s.key) })} />
            ))}
            <Group>
              <Button size="xs" variant="default" leftSection={<IconPlus size={14} />}
                onClick={() => setLevel(l.key, {
                  preset: null,
                  shifts: [...l.shifts, { ...presetShifts('one-team', homeTz)[0], name: `SHIFT${l.shifts.length + 1}`, key: nextKey++, people: [] }],
                })}>Add a shift</Button>
            </Group>
          </Stack>
        </Card>
      ))}

      <Group>
        <Menu>
          <Menu.Target>
            <Button variant="default" leftSection={<IconPlus size={16} />} rightSection={<IconChevronDown size={14} />}
              disabled={levels.length >= MAX_LEVELS}>Add a level</Button>
          </Menu.Target>
          <Menu.Dropdown>
            {PRESETS.map((p) => (
              <Menu.Item key={p.value} onClick={() => setLevels((ls) => [...ls, newLevel(ls.length, p.value, homeTz)])}>{p.label}</Menu.Item>
            ))}
          </Menu.Dropdown>
        </Menu>
        {hidden > 0 && <Text size="xs" c="dimmed">{hidden} PagerDuty user(s) with a read-only role or no email aren't offered: they can't be on a schedule.</Text>}
      </Group>

      {unlisted.length > 0 && (
        <Alert color="yellow">{unlisted.join(', ')} will be added to the Lists tab. PagerDuty doesn't accept every time zone name; if building fails, pick one already on the list.</Alert>
      )}
      {problems.length > 0 && (
        <Alert color="gray" title="Before you can make the workbook">{problems.map((p) => <div key={p}>{p}</div>)}</Alert>
      )}
      {error && <Alert color="red" title="Could not make the workbook">{error}</Alert>}
      <Group>
        <Button leftSection={<IconFilePlus size={16} />} disabled={problems.length > 0} loading={busy} onClick={create}>
          Make the workbook
        </Button>
        <Text size="xs" c="dimmed">Check & fix then shows any hours a level leaves uncovered.</Text>
      </Group>
    </Stack>
  );
}

function ShiftCard({ s, zoneData, userData, byId, canRemove, onChange, onRemove }: {
  s: ShiftDraft; zoneData: { group: string; items: string[] }[]; userData: { value: string; label: string }[];
  byId: Map<string, PDUser>; canRemove: boolean; onChange: (patch: Partial<ShiftDraft>) => void; onRemove: () => void;
}) {
  const move = (id: string, by: number) => {
    const p = [...s.people], i = p.indexOf(id), j = i + by;
    if (j < 0 || j >= p.length) return;
    [p[i], p[j]] = [p[j], p[i]];
    onChange({ people: p });
  };
  const hours = hoursOf({ ...s, people: [] });
  return (
    <Card withBorder p="sm">
      <Stack gap="xs">
        <Group align="flex-end" gap="sm">
          <TextInput label="Shift" w={110} value={s.name} onChange={(e) => onChange({ name: e.currentTarget.value.toUpperCase() })} />
          <Select label="Time zone" w={210} data={zoneData} value={s.timeZone} searchable allowDeselect={false}
            onChange={(v) => v && onChange({ timeZone: v })} />
          <TextInput label="Starts" type="time" w={135} value={s.start} onChange={(e) => onChange({ start: e.currentTarget.value })} />
          <TextInput label="Ends" type="time" w={135} value={s.end} onChange={(e) => onChange({ end: e.currentTarget.value })} />
          {hours > 0 && <Badge variant="light" color="gray" mb={6}>{hours} h</Badge>}
          <Tooltip label="Remove this shift">
            <ActionIcon variant="subtle" color="red" disabled={!canRemove} onClick={onRemove} mb={4} ml="auto"><IconTrash size={16} /></ActionIcon>
          </Tooltip>
        </Group>
        <Group gap="sm" align="center">
          <Chip.Group multiple value={s.days.map(String)} onChange={(v) => onChange({ days: v.map(Number).sort() })}>
            <Group gap={4}>{DAY_NAMES.map((d, i) => <Chip key={d} value={String(i)} size="xs">{d}</Chip>)}</Group>
          </Chip.Group>
          <SegmentedControl size="xs" value={s.mode}
            onChange={(v) => onChange({ mode: v as Mode, ...(v === 'take turns' ? { weeks: 'every' as Weeks } : {}) })}
            data={[{ value: 'take turns', label: 'Take turns' }, { value: 'together', label: 'All at once' }]} />
          {s.mode === 'take turns' ? (
            <Select size="xs" w={170} value={s.handoff} allowDeselect={false} aria-label="Hand-off"
              onChange={(v) => v && onChange({ handoff: v as Handoff })}
              data={[{ value: 'daily', label: 'Hand off every shift' }, { value: 'weekly', label: 'Hand off weekly' },
                { value: 'fortnightly', label: 'Hand off every 2 weeks' }]} />
          ) : (
            <Select size="xs" w={170} value={s.weeks} allowDeselect={false} aria-label="Weeks"
              onChange={(v) => v && onChange({ weeks: v as Weeks })}
              data={[{ value: 'every', label: 'Every week' }, { value: 'week1', label: 'Week 1 of 2' }, { value: 'week2', label: 'Week 2 of 2' }]} />
          )}
        </Group>
        <MultiSelect placeholder={s.people.length ? '' : 'People: search PagerDuty users'} data={userData} value={s.people}
          onChange={(v) => onChange({ people: v })} searchable clearable selectFirstOptionOnChange hidePickedOptions maxDropdownHeight={320}
          nothingFoundMessage="No such user" aria-label="People" />
        {s.mode === 'take turns' && s.people.length > 1 && (
          <Group gap={6}>
            <Text size="xs" c="dimmed">Order:</Text>
            {s.people.map((id, j) => (
              <Group key={id} gap={2}>
                <Text size="xs">{j + 1}. {byId.get(id)?.name}</Text>
                <ActionIcon size="xs" variant="subtle" disabled={j === 0} onClick={() => move(id, -1)} aria-label="Earlier"><IconArrowUp size={12} /></ActionIcon>
                <ActionIcon size="xs" variant="subtle" disabled={j === s.people.length - 1} onClick={() => move(id, 1)} aria-label="Later"><IconArrowDown size={12} /></ActionIcon>
              </Group>
            ))}
          </Group>
        )}
        <Text size="xs" c="dimmed">
          {describeShift({ ...s, people: [] })}
          {s.mode === 'take turns' ? '. The first person starts this week.' : s.weeks !== 'every' ? '. Week 1 is this week.' : '.'}
        </Text>
      </Stack>
    </Card>
  );
}
