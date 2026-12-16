import { useState } from 'react';
import { Alert, Button, Card, Group, SegmentedControl, Stack, Text } from '@mantine/core';
import { Dropzone } from '@mantine/dropzone';
import { IconArrowRight, IconFileSpreadsheet, IconUpload, IconX } from '@tabler/icons-react';
import { type Workbook, hasSheet, loadWorkbook } from '../lib/workbook';
import type { PDUser } from '../lib/rota';
import { NewRotaForm } from './NewRotaForm';

const NEEDED = ['0 Read Me', '1 Shifts', '2 Patterns', '3 People', '4 Leave', 'Lists'];
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function WorkbookStep({ book, onLoaded, onNext, users, account }: {
  book: Workbook | null; onLoaded: (b: Workbook) => void; onNext: () => void; users: PDUser[]; account: string;
}) {
  const [how, setHow] = useState<'upload' | 'new'>('upload');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(file: File) {
    setBusy(true);
    setError(null);
    try {
      const b = await loadWorkbook(new Uint8Array(await file.arrayBuffer()), file.name);
      const missing = NEEDED.filter((t) => !hasSheet(b, t));
      if (missing.length) throw new Error(`This doesn't look like a rota workbook: no ${missing.map((t) => `"${t}"`).join(', ')} tab.`);
      onLoaded(b);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack mt="md">
      <SegmentedControl value={how} onChange={(v) => setHow(v as 'upload' | 'new')} w="fit-content"
        data={[{ value: 'upload', label: 'Use a workbook I have' }, { value: 'new', label: 'Start a new rota' }]} />
      {how === 'new' ? (
        <NewRotaForm users={users} account={account} onCreated={onLoaded} />
      ) : (<>
      <Dropzone onDrop={(files) => files[0] && load(files[0])} onReject={() => setError('Choose one .xlsx file.')}
        maxFiles={1} accept={[XLSX]} loading={busy}>
        <Group justify="center" gap="xl" mih={160} style={{ pointerEvents: 'none' }}>
          <Dropzone.Accept><IconUpload size={48} /></Dropzone.Accept>
          <Dropzone.Reject><IconX size={48} /></Dropzone.Reject>
          <Dropzone.Idle><IconFileSpreadsheet size={48} stroke={1.5} /></Dropzone.Idle>
          <div>
            <Text size="lg">Drop the rota workbook here, or click to choose it</Text>
            <Text size="sm" c="dimmed" mt={4}>A rota workbook (.xlsx), such as one made with "Start a new rota". It stays in this browser; nothing is uploaded.</Text>
          </div>
        </Group>
      </Dropzone>
      {error && <Alert color="red" title="Could not read the workbook">{error}</Alert>}
      {book && (
        <Card withBorder>
          <Group justify="space-between">
            <Text size="sm">{book.fresh ? 'Made' : 'Loaded'} <b>{book.fileName}</b>. Drop another file to replace it.</Text>
            <Button size="xs" rightSection={<IconArrowRight size={14} />} onClick={onNext}>Continue with this workbook</Button>
          </Group>
        </Card>
      )}
      </>)}
    </Stack>
  );
}
