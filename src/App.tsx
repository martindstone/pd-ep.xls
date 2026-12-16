import { useMemo, useState } from 'react';
import { Alert, AppShell, Button, Badge, Container, Group, Stepper, Text, Title } from '@mantine/core';
import { IconAlertTriangle, IconCalendarCog, IconDownload } from '@tabler/icons-react';
import { downloadWorkbook } from './ui/download';
import type { Account } from './lib/pd';
import { PD } from './lib/pd';
import { type PDUser, usersFromTab } from './lib/rota';
import type { Workbook } from './lib/workbook';
import { type Analysis, analyse } from './lib/checks';
import { ConnectStep } from './ui/ConnectStep';
import { WorkbookStep } from './ui/WorkbookStep';
import { CheckStep } from './ui/CheckStep';
import { BuildStep } from './ui/BuildStep';

/** offline: development only; users come from the workbook's Users tab and nothing reaches PagerDuty. */
export interface Connection { token: string; account: Account; users: PDUser[]; offline?: boolean }

export function App() {
  const [step, setStep] = useState(0);
  const [conn, setConn] = useState<Connection | null>(null);
  const [book, setBook] = useState<Workbook | null>(null);
  const [version, setVersion] = useState(0); // bumps when the workbook is edited in place
  const [loadedVersion, setLoadedVersion] = useState(0); // version when the workbook was loaded or made
  const [savedVersion, setSavedVersion] = useState(-1); // version last downloaded

  const users = useMemo(() => (conn?.offline && book ? usersFromTab(book) : conn?.users ?? []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conn, book, version]);
  const analysis: Analysis | null = useMemo(
    () => (conn && book ? analyse(book, users) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conn, book, version, users],
  );
  const pd = useMemo(() => (conn ? new PD(conn.token) : null), [conn]);
  const edited = !!book && version !== loadedVersion;
  // A workbook made in this page exists nowhere else, and it is what leave and later rebuilds come
  // from: it must be downloaded (again, after any edit) before building. An uploaded workbook that
  // was fixed here only gets a reminder, since the user's own file still builds.
  const mustDownload = !!book?.fresh && savedVersion !== version;
  const unsavedFixes = !!book && !book.fresh && edited && savedVersion !== version;
  const ready = !!analysis && !analysis.blocking.length && !analysis.unmatched.length && !mustDownload;

  return (
    <AppShell header={{ height: 56 }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Group gap="xs">
            <IconCalendarCog size={24} />
            <Title order={4}>Rota Builder</Title>
            <Text c="dimmed" size="sm">workbook → PagerDuty schedules and escalation policy</Text>
          </Group>
          {conn && <Badge variant="light" size="lg">{conn.account.subdomain}</Badge>}
        </Group>
      </AppShell.Header>
      <AppShell.Main>
        <Container size="lg">
          <Stepper active={step} onStepClick={setStep} mt="sm">
            <Stepper.Step label="Connect" description={conn ? conn.account.subdomain : 'PagerDuty API key'}>
              <ConnectStep conn={conn} onConnected={(c) => { setConn(c); setStep(1); }} onDisconnect={() => { setConn(null); setStep(0); }} />
            </Stepper.Step>
            <Stepper.Step label="Workbook" description={book ? book.fileName : 'Upload or start one'} disabled={!conn}>
              {conn && <WorkbookStep book={book} users={conn.users} account={conn.account.subdomain} onNext={() => setStep(2)}
                onLoaded={(b) => { setBook(b); setVersion(version + 1); setLoadedVersion(version + 1); setSavedVersion(-1); setStep(2); }} />}
            </Stepper.Step>
            <Stepper.Step label="Check & fix" description={analysis ? summary(analysis, mustDownload) : 'Problems and gaps'} disabled={!book}
              color={analysis && analysis.blocking.length ? 'red' : undefined}>
              {analysis && book && conn && (
                <CheckStep book={book} analysis={analysis} users={users} onEdited={() => setVersion((v) => v + 1)}
                  onNext={() => setStep(3)} ready={ready} edited={edited} mustDownload={mustDownload}
                  unsavedFixes={unsavedFixes} onDownloaded={() => setSavedVersion(version)} />
              )}
            </Stepper.Step>
            <Stepper.Step label="Build" description="Preview, then apply" disabled={!ready}>
              {unsavedFixes && (
                <Alert color="yellow" mt="md" icon={<IconAlertTriangle />}>
                  You fixed the workbook in this page but haven't downloaded it. The build uses the fixes; download the fixed
                  workbook so your own file has them too.
                  <Group mt="xs">
                    <Button size="xs" variant="filled" color="blue" leftSection={<IconDownload size={14} />}
                      onClick={async () => { const v = version; await downloadWorkbook(book!); setSavedVersion(v); }}>
                      Download the fixed workbook
                    </Button>
                  </Group>
                </Alert>
              )}
              {analysis && pd && conn && book && (
                <BuildStep pd={pd} account={conn.account} rota={analysis.rota} fileName={book.fileName} offline={!!conn.offline} />
              )}
            </Stepper.Step>
          </Stepper>
        </Container>
      </AppShell.Main>
    </AppShell>
  );
}

function summary(a: Analysis, mustDownload: boolean): string {
  if (a.blocking.length) return `${a.blocking.length} problem(s)`;
  if (a.unmatched.length) return `${a.unmatched.length} without a PagerDuty user`;
  if (mustDownload) return 'Download it, then build';
  return 'Ready to build';
}
