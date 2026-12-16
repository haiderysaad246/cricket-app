import { Capacitor } from "@capacitor/core";
import {
  CapacitorSQLite,
  SQLiteConnection,
  type SQLiteDBConnection,
} from "@capacitor-community/sqlite";
import type { DocumentBucket } from "./domain";

const databaseName = "cricket_offline_scorer";
const sqlite = new SQLiteConnection(CapacitorSQLite);
let databasePromise: Promise<SQLiteDBConnection> | null = null;

function getDatabase(): Promise<SQLiteDBConnection> {
  if (!databasePromise) {
    databasePromise = (async () => {
      const exists = await sqlite.isConnection(databaseName, false);
      const database = exists.result
        ? await sqlite.retrieveConnection(databaseName, false)
        : await sqlite.createConnection(
            databaseName,
            false,
            "no-encryption",
            1,
            false,
          );
      const open = await database.isDBOpen();
      if (!open.result) await database.open();
      await database.execute(`
        CREATE TABLE IF NOT EXISTS documents (
          bucket TEXT NOT NULL,
          id TEXT NOT NULL,
          payload TEXT NOT NULL,
          PRIMARY KEY (bucket, id)
        );
        CREATE INDEX IF NOT EXISTS documents_bucket_idx ON documents(bucket);
      `);
      return database;
    })();
  }
  return databasePromise;
}

function readWebBucket(bucket: DocumentBucket): unknown[] {
  const raw = localStorage.getItem(`cricket-offline:${bucket}`);
  if (!raw) return [];
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value)) {
    throw new Error(`Stored ${bucket} data is not a list.`);
  }
  return value;
}

function writeWebBucket(bucket: DocumentBucket, documents: unknown[]): void {
  localStorage.setItem(`cricket-offline:${bucket}`, JSON.stringify(documents));
}

export async function listDocuments<T>(bucket: DocumentBucket): Promise<T[]> {
  if (Capacitor.getPlatform() === "web") {
    return readWebBucket(bucket) as T[];
  }
  const database = await getDatabase();
  const result = await database.query(
    "SELECT payload FROM documents WHERE bucket = ? ORDER BY rowid",
    [bucket],
  );
  return (result.values ?? []).map((row) => JSON.parse(row.payload) as T);
}

export async function saveDocument<T extends { _id: string }>(
  bucket: DocumentBucket,
  document: T,
): Promise<void> {
  if (Capacitor.getPlatform() === "web") {
    const documents = readWebBucket(bucket);
    const currentIndex = documents.findIndex(
      (item) => (item as { _id?: string })._id === document._id,
    );
    if (currentIndex === -1) documents.push(document);
    else documents[currentIndex] = document;
    writeWebBucket(bucket, documents);
    return;
  }
  const database = await getDatabase();
  await database.run(
    "INSERT OR REPLACE INTO documents (bucket, id, payload) VALUES (?, ?, ?)",
    [bucket, document._id, JSON.stringify(document)],
  );
}

export async function deleteDocument(
  bucket: DocumentBucket,
  id: string,
): Promise<void> {
  if (Capacitor.getPlatform() === "web") {
    writeWebBucket(
      bucket,
      readWebBucket(bucket).filter(
        (item) => (item as { _id?: string })._id !== id,
      ),
    );
    return;
  }
  const database = await getDatabase();
  await database.run("DELETE FROM documents WHERE bucket = ? AND id = ?", [
    bucket,
    id,
  ]);
}

export async function replaceDocuments<T extends { _id: string }>(
  bucket: DocumentBucket,
  documents: T[],
): Promise<void> {
  if (Capacitor.getPlatform() === "web") {
    writeWebBucket(bucket, documents);
    return;
  }
  const database = await getDatabase();
  const set = [
    {
      statement: "DELETE FROM documents WHERE bucket = ?",
      values: [bucket],
    },
    ...documents.map((document) => ({
      statement: "INSERT INTO documents (bucket, id, payload) VALUES (?, ?, ?)",
      values: [bucket, document._id, JSON.stringify(document)],
    })),
  ];
  await database.executeSet(set);
}
