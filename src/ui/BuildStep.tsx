import { useEffect, useMemo, useState } from 'react';
import {
  Alert, Anchor, Badge, Button, Card, Checkbox, Group, List, Loader, Modal, NumberInput, Radio, ScrollArea, Select,
  Stack, Switch, Table, Text, TextInput, Title,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconAlertTriangle, IconCircleCheck, IconEye, IconRocket } from '@tabler/icons-react';
import { PD, type Account } from '../lib/pd';
import type { Rota } from '../lib/rota';
import {
  type BuildTarget, type LogKind, type PolicyTarget, type VerifyResult, MANAGED_TAG, build, buildLevels, resolveTarget, verify,
} from '../lib/sync';
import { explain } from './ConnectStep';

interface Line { kind: LogKind; text: string }
interface EP { id: string; name: string; managed: boolean }

export function BuildStep({ pd, account, rota, fileName, offline }: {
  pd: PD; account: Account; rota: Rota; fileName: string; offline: boolean;
}) {
  const [policies, setPolicies] = useState<EP[] | null>(null);
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [newName, setNewName] = useState(rota.name);
  const [existingId, setExistingId] = useState<string | null>(null);
  const [delay, setDelay] = useState<number>(30);
  const [target, setTarget] = useState<BuildTarget | null>(null);
  const [resolving, setResolving] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [running, setRunning] = useState<'preview' | 'apply' | 'verify' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewed, setPreviewed] = useState<string | null>(null); // options key of the last good preview
  const [confirm, setConfirm] = useState(false);
  const [done, setDone] = useState<{ policyId: string | null; verify: VerifyResult[] } | null>(null);
  const [showKeep, setShowKeep] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const levels = useMemo(() => buildLevels(rota), [rota]);

  useEffect(() => {
    if (offline) { setPolicies([]); return; }
    pd.listAll('escalation_policies', 'escalation_policies')
      .then((eps) => {
        const list: EP[] = eps.map((e: any) => ({ id: e.id, name: e.name, managed: (e.description ?? '').includes(MANAGED_TAG) }))
          .sort((a: EP, b: EP) => a.name.localeCompare(b.name));
        setPolicies(list);
        // Building again? Start from the policy made for this rota last time.
        const mine = list.find((p) => p.name === rota.name && p.managed);
        if (mine) { setMode('existing'); setExistingId(mine.id); }
      })
      .catch((e) => setError(explain(e)));
  }, [pd, offline, rota.name]);

  const choice: PolicyTarget | null = mode === 'new'
    ? { kind: 'new', name: newName.trim() }
    : (existingId ? { kind: 'existing', id: existingId } : null);
  const [debounced] = useDebouncedValue(JSON.stringify(choice), 400);

  // Work out what the choice means (which schedules are new, updated, taken over) before any preview.
  useEffect(() => {
    const c: PolicyTarget | null = JSON.parse(debounced);
    setTarget(null);
    setUnderstood(false);
    setPreviewed(null);
    setError(null);
    if (!c || offline || !policies) return;
    let stale = false;
    setResolving(true);
    resolveTarget(pd, levels, c)
      .then((t) => { if (!stale) setTarget(t); })
      .catch((e) => { if (!stale) setError(explain(e)); })
      .finally(() => { if (!stale) setResolving(false); });
    return () => { stale = true; };
  }, [debounced, pd, levels, offline, policies, refresh]);

  const optionsKey = JSON.stringify([debounced, delay, refresh]);
  const nameTaken = mode === 'new' && !!target && !resolving && target.blockers.some((b) => b.includes('already exists'));
  const ok = !!target && !target.blockers.length && (!target.warnings.length || understood);
  const canRun = ok && !running && !resolving && JSON.stringify(choice) === debounced;

  async function run(dryRun: boolean) {
    if (!target) return;
    setRunning(dryRun ? 'preview' : 'apply');
    setError(null);
    setDone(null);
    setLines([]);
    const log = (kind: LogKind, text: string) => setLines((l) => [...l, { kind, text }]);
    try {
      const client = new PD(pd.token, dryRun);
      const res = await build(client, rota, { delay, target, source: fileName }, log);
      if (dryRun) {
        setPreviewed(optionsKey);
        return;
      }
      setRunning('verify');
      log('heading', 'checking what PagerDuty will page against the workbook (next 28 days)…');
      const v = await verify(client, rota, res.schedIds, 28);
      for (const r of v) {
        if (!r.missing.length && !r.unexpected.length) log('ok', `${r.level}: OK (${r.expected} shifts)`);
        else log('error', `${r.level}: ${r.missing.length} missing, ${r.unexpected.length} unexpected of ${r.expected} shifts`);
      }
      setDone({ policyId: res.policyId, verify: v });
      // From now on this is the existing policy to update.
      if (res.policyId) {
        const id = res.policyId;
        setPolicies((ps) => (ps && !ps.some((p) => p.id === id)
          ? [...ps, { id, name: target.policy.name, managed: true }].sort((a, b) => a.name.localeCompare(b.name)) : ps));
        setMode('existing');
        setExistingId(id);
      }
      setRefresh((r) => r + 1);
    } catch (e) {
      setError(explain(e));
      if (dryRun) setPreviewed(null);
    } finally {
      setRunning(null);
    }
  }

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const l of lines) c[l.kind] = (c[l.kind] ?? 0) + 1;
    return c;
  }, [lines]);
  const changes = (counts.create ?? 0) + (counts.update ?? 0) + (counts.delete ?? 0);

  if (offline) {
    return <Alert mt="md" color="gray" title="Offline">Connect with a PagerDuty API key to preview and build.</Alert>;
  }

  return (
    <Stack mt="md">
      <Card withBorder>
        <Stack>
          <Title order={5}>Where to build</Title>
          <Radio.Group value={mode} onChange={(v) => setMode(v as 'new' | 'existing')}>
            <Stack gap="xs">
              <Radio value="new" label="Create a new escalation policy, with new schedules" />
              <Radio value="existing" label="Update an existing escalation policy and the schedules it uses" />
            </Stack>
          </Radio.Group>
          {mode === 'new' ? (
            <TextInput label="Policy name" description="Schedules are named after it: one per level." value={newName}
              onChange={(e) => setNewName(e.currentTarget.value)} maw={480}
              error={nameTaken ? 'This name is already in use in PagerDuty. Choose another, or update the existing policy.' : undefined} />
          ) : (
            <Select label="Policy" searchable placeholder={policies ? 'Choose a policy…' : 'Loading policies…'} maw={480}
              data={(policies ?? []).map((p) => ({ value: p.id, label: `${p.name}${p.managed ? ' · made by this tool' : ''}` }))}
              value={existingId} onChange={setExistingId} rightSection={policies ? undefined : <Loader size="xs" />} maxDropdownHeight={320} />
          )}
          <NumberInput label="Minutes before escalating to the next level" value={delay} min={1} max={1440} w={300}
            onChange={(v) => { setDelay(typeof v === 'number' ? v : 30); setPreviewed(null); }} />
        </Stack>
      </Card>

      {resolving && <Group gap="xs"><Loader size="xs" /><Text size="sm" c="dimmed">Looking at what's in PagerDuty…</Text></Group>}
      {target && !resolving && <TargetCard target={target} understood={understood} onUnderstood={setUnderstood} />}

      <Group>
        <Button leftSection={<IconEye size={16} />} variant="light" onClick={() => run(true)} loading={running === 'preview'} disabled={!canRun}>
          Preview changes
        </Button>
        <Button leftSection={<IconRocket size={16} />} color="red" onClick={() => setConfirm(true)}
          disabled={!canRun || previewed !== optionsKey} loading={running === 'apply' || running === 'verify'}>
          Apply to PagerDuty
        </Button>
        {previewed !== optionsKey && canRun && <Text size="sm" c="dimmed">Preview first; Apply makes exactly the previewed changes.</Text>}
      </Group>

      {error && <Alert color="red" title="Stopped">{error}</Alert>}

      {done && (
        <Alert color={done.verify.every((v) => !v.missing.length && !v.unexpected.length) ? 'green' : 'orange'} icon={<IconCircleCheck />}
          title="Built in PagerDuty">
          <Stack gap={4}>
            {done.policyId && account.baseUrl && (
              <Anchor href={`${account.baseUrl}/escalation_policies/${done.policyId}`} target="_blank">Open the escalation policy in PagerDuty</Anchor>
            )}
            <VerifyTable rows={done.verify} />
            <Text size="sm" c="dimmed">Next time, choose "Update an existing escalation policy" with this policy.</Text>
          </Stack>
        </Alert>
      )}

      {lines.length > 0 && (
        <Card withBorder>
          <Group justify="space-between" mb="xs">
            <Group gap="xs">
              <Title order={5}>{running === 'preview' || previewed === optionsKey ? 'Plan' : 'Log'}</Title>
              {(counts.create ?? 0) > 0 && <Badge color="green" variant="light">{counts.create} create</Badge>}
              {(counts.update ?? 0) > 0 && <Badge color="blue" variant="light">{counts.update} update</Badge>}
              {(counts.delete ?? 0) > 0 && <Badge color="red" variant="light">{counts.delete} delete</Badge>}
              {(counts.keep ?? 0) > 0 && <Badge color="gray" variant="light">{counts.keep} unchanged</Badge>}
              {(counts.warn ?? 0) > 0 && <Badge color="yellow" variant="light">{counts.warn} warning</Badge>}
              {running && <Loader size="xs" />}
            </Group>
            <Switch size="xs" label="Show unchanged" checked={showKeep} onChange={(e) => setShowKeep(e.currentTarget.checked)} />
          </Group>
          <ScrollArea.Autosize mah={480}>
            <Stack gap={2}>
              {lines.filter((l) => showKeep || l.kind !== 'keep').map((l, i) => <LogLine key={i} line={l} />)}
            </Stack>
          </ScrollArea.Autosize>
          {previewed === optionsKey && !changes && <Text size="sm" mt="xs" c="green">PagerDuty already matches the workbook. Nothing to change.</Text>}
        </Card>
      )}

      <Modal opened={confirm} onClose={() => setConfirm(false)} title="Apply these changes to PagerDuty?" centered>
        <Stack>
          <Text size="sm">Account: <b>{account.subdomain}</b></Text>
          <Text size="sm">Policy: <b>{target?.policy.name}</b>{target?.policy.id ? ` (${target.policy.id})` : ' (new)'}</Text>
          <Group gap="xs">
            <Badge color="green" variant="light">{counts.create ?? 0} create</Badge>
            <Badge color="blue" variant="light">{counts.update ?? 0} update</Badge>
            <Badge color="red" variant="light">{counts.delete ?? 0} delete</Badge>
          </Group>
          {((counts.delete ?? 0) > 0 || !!target?.warnings.length) && (
            <Text size="sm" c="red">Deleted rotations lose their past shifts in PagerDuty, and deleted overrides and schedules are gone. This can't be undone.</Text>
          )}
          <Group justify="end">
            <Button variant="default" onClick={() => setConfirm(false)}>Cancel</Button>
            <Button color="red" onClick={() => { setConfirm(false); run(false); }}>Apply</Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

function TargetCard({ target, understood, onUnderstood }: { target: BuildTarget; understood: boolean; onUnderstood: (v: boolean) => void }) {
  const p = target.policy;
  return (
    <Card withBorder>
      <Stack gap="sm">
        <Title order={5}>{target.blockers.length ? "Can't build like this" : 'What this will do'}</Title>
        {target.blockers.length > 0 ? (
          <Alert color="red" icon={<IconAlertTriangle />}>
            <List size="sm">{target.blockers.map((b) => <List.Item key={b}>{b}</List.Item>)}</List>
          </Alert>
        ) : (<>
        <Text size="sm">
          Policy <b>{p.name || '(no name)'}</b>: {p.id
            ? (p.managed ? `update (${p.id}, made by this tool)` : `take over (${p.id}) and replace its ${p.ruleCount} rule(s)`)
            : 'create'}
        </Text>
        <Table withRowBorders={false} verticalSpacing={2}>
          <Table.Tbody>
            {target.levels.map((l) => (
              <Table.Tr key={l.level}>
                <Table.Td w={80}><b>{l.level}</b></Table.Td>
                <Table.Td>
                  {!l.schedule
                    ? <><Badge size="sm" color="green" variant="light" mr={6}>new</Badge>{l.newName}</>
                    : l.schedule.managed
                      ? <><Badge size="sm" color="blue" variant="light" mr={6}>update</Badge>{l.schedule.name} ({l.schedule.id})</>
                      : <><Badge size="sm" color="orange" variant="light" mr={6}>take over</Badge>{l.schedule.name} ({l.schedule.id})</>}
                </Table.Td>
              </Table.Tr>
            ))}
            {target.unlinked.map((u) => (
              <Table.Tr key={u.id}>
                <Table.Td w={80} c="dimmed">—</Table.Td>
                <Table.Td>
                  <Badge size="sm" color={u.kind === 'schedule' && u.managed ? 'red' : 'gray'} variant="light" mr={6}>
                    {u.kind === 'schedule' && u.managed ? 'delete' : 'remove from policy'}
                  </Badge>
                  {u.kind} {u.name} ({u.id})
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        {target.warnings.length > 0 && (
          <Alert color="orange" icon={<IconAlertTriangle />} title="This can't be undone">
            <Stack gap="xs">
              <List size="sm">{target.warnings.map((w) => <List.Item key={w}>{w}</List.Item>)}</List>
              <Checkbox label="I understand; go ahead" checked={understood} onChange={(e) => onUnderstood(e.currentTarget.checked)} />
            </Stack>
          </Alert>
        )}
        </>)}
      </Stack>
    </Card>
  );
}

const COLORS: Record<LogKind, string | undefined> = {
  info: undefined, keep: 'dimmed', create: 'green', update: 'blue', delete: 'red', warn: 'orange', ok: 'green', error: 'red', heading: undefined,
};

function LogLine({ line }: { line: Line }) {
  return (
    <Text ff="monospace" fz="xs" c={COLORS[line.kind]} fw={line.kind === 'heading' ? 700 : undefined}
      pl={line.kind === 'heading' ? 0 : 'md'} mt={line.kind === 'heading' ? 'xs' : 0} style={{ whiteSpace: 'pre-wrap' }}>
      {line.kind === 'warn' ? 'warning: ' : ''}{line.text}
    </Text>
  );
}

function VerifyTable({ rows }: { rows: VerifyResult[] }) {
  return (
    <Table withRowBorders={false} verticalSpacing={2}>
      <Table.Tbody>
        {rows.map((r) => (
          <Table.Tr key={r.level}>
            <Table.Td w={80}><b>{r.level}</b></Table.Td>
            <Table.Td>
              {!r.missing.length && !r.unexpected.length
                ? `matches the workbook (${r.expected} shifts in the next 28 days)`
                : `${r.missing.length} shift(s) missing and ${r.unexpected.length} unexpected, of ${r.expected}. PagerDuty may still be processing; preview again in a minute.`}
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}
