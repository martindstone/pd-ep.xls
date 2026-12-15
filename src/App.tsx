import { useMemo, useState } from 'react';
import { AppShell, Badge, Container, Group, Stepper, Text, Title } from '@mantine/core';
import { IconCalendarCog } from '@tabler/icons-react';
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
  const [skipUnmatched, setSkipUnmatched] = useState(false);

  const users = useMemo(() => (conn?.offline && book ? usersFromTab(book) : conn?.users ?? []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conn, book, version]);
  const analysis: Analysis | null = useMemo(
    () => (conn && book ? analyse(book, users) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conn, book, version, users],
  );
  const pd = useMemo(() => (conn ? new PD(conn.token) : null), [conn]);
  const ready = !!analysis && !analysis.blocking.length && (skipUnmatched || !analysis.unmatched.length);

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
          <Stepper active={step} onStepClick={setStep} allowNextStepsSelect={false} mt="sm">
            <Stepper.Step label="Connect" description={conn ? conn.account.subdomain : 'PagerDuty API key'}>
              <ConnectStep conn={conn} onConnected={(c) => { setConn(c); setStep(1); }} onDisconnect={() => { setConn(null); setStep(0); }} />
            </Stepper.Step>
            <Stepper.Step label="Workbook" description={book ? book.fileName : 'Upload the rota'} disabled={!conn}>
              <WorkbookStep book={book} onLoaded={(b) => { setBook(b); setVersion((v) => v + 1); setStep(2); }} />
            </Stepper.Step>
            <Stepper.Step label="Check & fix" description={analysis ? summary(analysis) : 'Problems and gaps'} disabled={!book}
              color={analysis && analysis.blocking.length ? 'red' : undefined}>
              {analysis && book && conn && (
                <CheckStep book={book} analysis={analysis} users={users} skipUnmatched={skipUnmatched}
                  onSkipUnmatched={setSkipUnmatched} onEdited={() => setVersion((v) => v + 1)}
                  onNext={() => setStep(3)} ready={ready} />
              )}
            </Stepper.Step>
            <Stepper.Step label="Build" description="Preview, then apply" disabled={!ready}>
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

function summary(a: Analysis): string {
  if (a.blocking.length) return `${a.blocking.length} problem(s)`;
  if (a.unmatched.length) return `${a.unmatched.length} without a PagerDuty user`;
  return 'Ready to build';
}
