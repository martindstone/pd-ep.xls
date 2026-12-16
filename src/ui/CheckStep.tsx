import { useMemo, useState } from 'react';
import {
  Accordion, Alert, Badge, Button, Card, Group, List, Select, SimpleGrid, Stack, Table, Text, Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertTriangle, IconArrowRight, IconCircleCheck, IconDownload, IconWand } from '@tabler/icons-react';
import type { Analysis, EmailFix } from '../lib/checks';
import { applyEmailFix, tabOf } from '../lib/checks';
import type { PDUser } from '../lib/rota';
import type { Workbook } from '../lib/workbook';
import { downloadWorkbook } from './download';

export function CheckStep({ book, analysis, users, onEdited, onNext, ready, edited, mustDownload, unsavedFixes, onDownloaded }: {
  book: Workbook; analysis: Analysis; users: PDUser[];
  onEdited: () => void; onNext: () => void; ready: boolean; edited: boolean; mustDownload: boolean; unsavedFixes: boolean;
  onDownloaded: () => void;
}) {
  const { rota } = analysis;
  const people = new Set(rota.people.map((p) => p.name)).size;

  async function download() {
    await downloadWorkbook(book);
    onDownloaded();
  }

  return (
    <Stack mt="md">
      <SimpleGrid cols={{ base: 2, sm: 5 }}>
        <Stat label="Rota" value={rota.name || '(no name)'} />
        <Stat label="Levels" value={rota.levels.join(' → ') || '—'} />
        <Stat label="Shifts" value={Object.keys(rota.shifts).length} />
        <Stat label="People" value={people} />
        <Stat label="Leave rows in use" value={rota.leave.length} />
      </SimpleGrid>

      {analysis.blocking.length > 0 ? (
        <Problems title={`${analysis.blocking.length} problem(s) to fix in the workbook`} color="red" items={analysis.blocking} />
      ) : (
        <Alert color="green" icon={<IconCircleCheck />} title="No problems in the workbook">
          Shifts, patterns, people, levels and leave all check out.
        </Alert>
      )}

      {analysis.fixes.length > 0 && (
        <EmailFixes book={book} fixes={analysis.fixes} users={users}
          onApplied={onEdited} />
      )}

      {analysis.unmatched.length > 0 && (
        <Card withBorder>
          <Stack gap="xs">
            <Group gap="xs"><IconAlertTriangle color="var(--mantine-color-orange-6)" /><Text fw={600}>People with no PagerDuty user</Text></Group>
            <List size="sm">{analysis.unmatched.map((e) => <List.Item key={e}>{e}</List.Item>)}</List>
            <Text size="sm" c="dimmed">
              Building would leave their shifts with nobody on call. Choose a PagerDuty user for each of them above (it can be
              someone else covering for now), or change the workbook and load it again.
            </Text>
          </Stack>
        </Card>
      )}

      {analysis.warnings.length > 0 && <Problems title={`${analysis.warnings.length} warning(s)`} color="yellow" items={analysis.warnings} />}

      {analysis.gaps.length > 0 && <Gaps analysis={analysis} />}

      <Group justify="space-between">
        <Button variant={mustDownload || unsavedFixes ? 'filled' : 'default'} color={mustDownload || unsavedFixes ? 'blue' : undefined}
          leftSection={<IconDownload size={16} />} onClick={download}>
          {book.fresh ? 'Download the workbook' : edited ? 'Download the fixed workbook' : 'Download a copy'}
        </Button>
        <Button rightSection={<IconArrowRight size={16} />} disabled={!ready} onClick={onNext}>Continue to build</Button>
      </Group>
      {mustDownload && (
        <Alert color="blue" icon={<IconDownload />} title={edited ? 'Download the workbook again before building' : 'Download the workbook before building'}>
          {edited ? 'It changed since you downloaded it. ' : ''}This workbook was made in this page and isn't saved anywhere yet. Keep the
          file: it's where you record leave and make changes, and every later build starts from it. (The page can only tell that
          you clicked Download, not that the file was saved.)
        </Alert>
      )}
      {unsavedFixes && <Text size="sm" c="dimmed">Your fixes are in this page's copy of the workbook. Download it and keep it as the master, so the next build starts from it.</Text>}
    </Stack>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <Card withBorder padding="sm">
      <Text size="xs" c="dimmed" tt="uppercase" fw={600}>{label}</Text>
      <Text fw={600} truncate>{value}</Text>
    </Card>
  );
}

function Problems({ title, color, items }: { title: string; color: string; items: string[] }) {
  const byTab = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const e of items) {
      const t = tabOf(e);
      if (!m.has(t)) m.set(t, []);
      m.get(t)!.push(e);
    }
    return [...m];
  }, [items]);
  return (
    <Alert color={color} title={title} icon={<IconAlertTriangle />}>
      <Stack gap="xs">
        {byTab.map(([tab, es]) => (
          <div key={tab}>
            <Text size="sm" fw={600}>{tab}</Text>
            <List size="sm">{es.map((e) => <List.Item key={e}>{e.replace(/^\d [A-Za-z]+ |^Lists |^Users /, '')}</List.Item>)}</List>
          </div>
        ))}
      </Stack>
    </Alert>
  );
}

function EmailFixes({ book, fixes, users, onApplied }: {
  book: Workbook; fixes: EmailFix[]; users: PDUser[]; onApplied: () => void;
}) {
  const [choice, setChoice] = useState<Record<string, string | null>>(
    () => Object.fromEntries(fixes.map((f) => [f.name, f.user ? f.user.id : null])));
  const options = useMemo(() => users.filter((u) => u.email)
    .map((u) => ({ value: u.id, label: `${u.name} <${u.email}>` }))
    .sort((a, b) => a.label.localeCompare(b.label)), [users]);
  const byId = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const chosen = fixes.filter((f) => choice[f.name]);

  function apply() {
    for (const f of chosen) applyEmailFix(book, f, byId.get(choice[f.name]!)!);
    notifications.show({ color: 'green', title: 'Emails filled in', message: `${chosen.length} person(s) updated in the workbook.` });
    onApplied();
  }

  return (
    <Card withBorder>
      <Stack gap="sm">
        <Group gap="xs"><IconWand /><Title order={5}>Fill in emails from PagerDuty</Title></Group>
        <Text size="sm" c="dimmed">These people have no email, or one that isn't a user in this account. Check each match before you apply it.</Text>
        <Table striped verticalSpacing={6}>
          <Table.Thead>
            <Table.Tr><Table.Th>Person</Table.Th><Table.Th>Now</Table.Th><Table.Th>PagerDuty user</Table.Th><Table.Th>Why</Table.Th></Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {fixes.map((f) => (
              <Table.Tr key={f.name}>
                <Table.Td><Text size="sm">{f.name}</Text><Text size="xs" c="dimmed">3 People row {f.rows.join(', ')}</Text></Table.Td>
                <Table.Td><Text size="sm" c={f.current ? undefined : 'dimmed'}>{f.current || '(blank)'}</Text></Table.Td>
                <Table.Td miw={300}>
                  <Select searchable clearable placeholder="Choose a user…" size="xs" value={choice[f.name]}
                    data={f.candidates.length ? [
                      { group: 'Possible matches', items: f.candidates.map((u) => ({ value: u.id, label: `${u.name} <${u.email}>` })) },
                      { group: 'Everyone', items: options.filter((o) => !f.candidates.some((c) => c.id === o.value)) },
                    ] : options}
                    onChange={(v) => setChoice((c) => ({ ...c, [f.name]: v }))} maxDropdownHeight={320} />
                </Table.Td>
                <Table.Td><Badge variant="light" color={f.user ? 'green' : f.candidates.length ? 'orange' : 'gray'}>{f.how}</Badge></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        <Group><Button onClick={apply} disabled={!chosen.length}>Apply {chosen.length} fix{chosen.length === 1 ? '' : 'es'}</Button></Group>
      </Stack>
    </Card>
  );
}

function Gaps({ analysis }: { analysis: Analysis }) {
  const anyGap = analysis.gaps.some((g) => g.hours > 0 || g.leave.length);
  return (
    <Card withBorder>
      <Stack gap="xs">
        <Title order={5}>Coverage over the next 28 days</Title>
        <Text size="sm" c="dimmed">Hours when nobody is on call at a level, after leave and cover. During a gap the policy skips that level.</Text>
        <Accordion variant="separated" multiple defaultValue={anyGap ? analysis.gaps.filter((g) => g.hours || g.leave.length).map((g) => g.level) : []}>
          {analysis.gaps.map((g) => (
            <Accordion.Item key={g.level} value={g.level}>
              <Accordion.Control>
                <Group justify="space-between" pr="md">
                  <Text fw={600}>{g.level}</Text>
                  {g.hours ? <Badge color="orange" variant="light">{g.hours} h with nobody on call</Badge> : <Badge color="green" variant="light">covered around the clock</Badge>}
                </Group>
              </Accordion.Control>
              <Accordion.Panel>
                {g.patterns.length === 0 && !g.leave.length && <Text size="sm">No gaps.</Text>}
                {g.patterns.length > 0 && (
                  <List size="sm">{g.patterns.map((p) => <List.Item key={p.when}>{p.when}{p.times > 1 ? `, ${p.times} times` : ''}</List.Item>)}</List>
                )}
                {g.leave.length > 0 && (
                  <>
                    <Text size="sm" fw={600} mt="xs">Caused by leave without cover</Text>
                    <List size="sm">{g.leave.map(([a, b]) => <List.Item key={a}>{fmt(a)} → {fmt(b)}</List.Item>)}</List>
                  </>
                )}
              </Accordion.Panel>
            </Accordion.Item>
          ))}
        </Accordion>
      </Stack>
    </Card>
  );
}

const fmt = (s: string) => s.replace('T', ' ').slice(0, 16) + ' UTC';
