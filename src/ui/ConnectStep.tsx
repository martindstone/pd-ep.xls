import { usersFromTab } from '../lib/rota';
import { loadWorkbook } from '../lib/workbook';
import { useEffect, useState } from 'react';
import { Alert, Button, Card, Checkbox, Group, List, PasswordInput, Progress, Stack, Text } from '@mantine/core';
import { IconCircleCheck, IconKey, IconLock, IconPlugConnected } from '@tabler/icons-react';
import { PD, PDError, connect, fetchUsers } from '../lib/pd';
import type { Connection } from '../App';

const STORE = 'rota-builder.pd-key';

export function ConnectStep({ conn, onConnected, onDisconnect }: {
  conn: Connection | null; onConnected: (c: Connection) => void; onDisconnect: () => void;
}) {
  const [token, setToken] = useState(() => sessionStorage.getItem(STORE) ?? '');
  const [remember, setRemember] = useState(() => !!sessionStorage.getItem(STORE));
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState<{ n: number; total: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (remember && token) sessionStorage.setItem(STORE, token);
    else sessionStorage.removeItem(STORE);
  }, [remember, token]);

  async function go() {
    setBusy(true);
    setError(null);
    setLoaded(null);
    try {
      const key = token.trim();
      const account = await connect(key);
      setLoaded({ n: 0, total: account.totalUsers });
      const users = await fetchUsers(new PD(key), (n) => setLoaded({ n, total: account.totalUsers }));
      onConnected({ token: key, account, users });
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  if (conn) {
    return (
      <Card withBorder mt="md" padding="lg">
        <Group justify="space-between">
          <Group>
            <IconCircleCheck color="var(--mantine-color-green-6)" />
            <div>
              <Text fw={600}>Connected to {conn.account.subdomain}</Text>
              <Text size="sm" c="dimmed">{conn.offline ? 'Offline: users come from the workbook; nothing reaches PagerDuty' : `${conn.users.length} PagerDuty users loaded`}</Text>
            </div>
          </Group>
          <Button variant="default" onClick={onDisconnect}>Disconnect</Button>
        </Group>
      </Card>
    );
  }

  return (
    <Card withBorder mt="md" padding="lg">
      <Stack>
        <PasswordInput label="PagerDuty REST API key" description="A user or account API key with write access, for the account the schedules go in."
          leftSection={<IconKey size={16} />} value={token} onChange={(e) => setToken(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && token.trim() && go()} autoComplete="off" spellCheck={false} />
        <Checkbox label="Remember the key in this browser tab until it's closed" checked={remember}
          onChange={(e) => setRemember(e.currentTarget.checked)} />
        <Group>
          <Button leftSection={<IconPlugConnected size={16} />} onClick={go} loading={busy} disabled={!token.trim()}>Connect</Button>
          {loaded && (
            <Stack gap={2} style={{ flex: 1 }}>
              <Text size="xs" c="dimmed">Loading users: {loaded.n}{loaded.total ? ` of ${loaded.total}` : ''}</Text>
              <Progress value={loaded.total ? (100 * loaded.n) / loaded.total : 50} animated size="sm" />
            </Stack>
          )}
        </Group>
        {error && <Alert color="red" title="Could not connect">{error}</Alert>}
        {import.meta.env.DEV && (
          <Group>
            <Button size="xs" variant="subtle" color="gray" onClick={async () => {
              // "Start a new rota" offline picks from the test users in test/fixtures/turns.xlsx.
              const res = await fetch('/test/fixtures/turns.xlsx');
              const users = res.ok ? usersFromTab(await loadWorkbook(new Uint8Array(await res.arrayBuffer()), 'turns.xlsx')) : [];
              onConnected({ token: '', offline: true, users, account: { subdomain: 'offline (dev only)', baseUrl: '', totalUsers: null } });
            }}>Dev only: continue offline, with users from the workbook's Users tab</Button>
          </Group>
        )}
        <Alert variant="light" color="gray" icon={<IconLock size={18} />}>
          <List size="sm" spacing={2}>
            <List.Item>The key goes only from this page to api.pagerduty.com. There is no server in between.</List.Item>
            <List.Item>It's kept in memory, or in this tab's session storage if you tick the box above.</List.Item>
            <List.Item>Nothing is written to PagerDuty until you preview the changes and press Apply.</List.Item>
          </List>
        </Alert>
      </Stack>
    </Card>
  );
}

export function explain(e: unknown): string {
  if (e instanceof PDError) {
    if (e.status === 401) return 'PagerDuty rejected the key (401). Check that it was copied whole and has not been revoked.';
    if (e.status === 403) return `The key isn't allowed to do this (403): ${e.method} ${e.path}. A read-only key can check a workbook but not build.`;
    return e.message;
  }
  if (e instanceof TypeError) return `Could not reach api.pagerduty.com (${e.message}). Check your network or proxy.`;
  return e instanceof Error ? e.message : String(e);
}
