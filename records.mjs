import {DatabaseSync} from 'node:sqlite';
import {mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';

const conflict = () => Object.assign(Error('Submission ID already used'), {status:409});

// Read user data from environment into psql variables; :'name' quotes SQL literals.
// Credentials come from libpq's standard PG* environment (including TLS settings).
function postgres(sql, variables = {}) {
  return new Promise((resolveResult, reject) => {
    const child = spawn('psql', ['-XqAt', '-v', 'ON_ERROR_STOP=1'], {
      env:{...process.env, PGCONNECT_TIMEOUT:'4', ...variables},
      timeout:10000, stdio:['pipe','pipe','ignore']
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', value => { output += value; });
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolveResult(output.trim());
      else reject(Error('Record store unavailable'));
    });
    child.stdin.end(sql);
  });
}

export async function openRecords(dir, managed = false) {
  const schema = 'CREATE TABLE IF NOT EXISTS comparison_records (id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL)';
  if (managed) {
    await postgres(schema+';');
    return {
      async save(id, kind, payload) {
        const result = await postgres(String.raw`\getenv id RECORD_ID
\getenv kind RECORD_KIND
\getenv payload RECORD_PAYLOAD
INSERT INTO comparison_records VALUES (:'id', :'kind', :'payload')
ON CONFLICT (id) DO UPDATE SET id=EXCLUDED.id
WHERE comparison_records.kind=EXCLUDED.kind AND comparison_records.payload=EXCLUDED.payload
RETURNING 1;
`, {RECORD_ID:id,RECORD_KIND:kind,RECORD_PAYLOAD:payload});
        if (result !== '1') throw conflict();
      },
      close() {}
    };
  }
  await mkdir(dir, {recursive:true});
  const db = new DatabaseSync(resolve(dir,'records.sqlite'));
  db.exec(schema);
  const save = db.prepare('INSERT INTO comparison_records VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET id=excluded.id WHERE comparison_records.kind=excluded.kind AND comparison_records.payload=excluded.payload RETURNING 1');
  return {
    save(id, kind, payload) { if (!save.get(id,kind,payload)) throw conflict(); },
    close() { db.close(); }
  };
}
