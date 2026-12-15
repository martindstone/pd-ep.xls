import { useState } from 'react';
import { Alert, Card, Group, Stack, Text } from '@mantine/core';
import { Dropzone } from '@mantine/dropzone';
import { IconFileSpreadsheet, IconUpload, IconX } from '@tabler/icons-react';
import { type Workbook, hasSheet, loadWorkbook } from '../lib/workbook';

const NEEDED = ['0 Read Me', '1 Shifts', '2 Patterns', '3 People', '4 Leave', 'Lists'];
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function WorkbookStep({ book, onLoaded }: { book: Workbook | null; onLoaded: (b: Workbook) => void }) {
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
      <Dropzone onDrop={(files) => files[0] && load(files[0])} onReject={() => setError('Choose one .xlsx file.')}
        maxFiles={1} accept={[XLSX]} loading={busy}>
        <Group justify="center" gap="xl" mih={160} style={{ pointerEvents: 'none' }}>
          <Dropzone.Accept><IconUpload size={48} /></Dropzone.Accept>
          <Dropzone.Reject><IconX size={48} /></Dropzone.Reject>
          <Dropzone.Idle><IconFileSpreadsheet size={48} stroke={1.5} /></Dropzone.Idle>
          <div>
            <Text size="lg">Drop the rota workbook here, or click to choose it</Text>
            <Text size="sm" c="dimmed" mt={4}>The .xlsx made by build_template.py. It stays in this browser; nothing is uploaded.</Text>
          </div>
        </Group>
      </Dropzone>
      {error && <Alert color="red" title="Could not read the workbook">{error}</Alert>}
      {book && (
        <Card withBorder>
          <Text size="sm">Loaded <b>{book.fileName}</b>. Drop another file to replace it.</Text>
        </Card>
      )}
    </Stack>
  );
}
