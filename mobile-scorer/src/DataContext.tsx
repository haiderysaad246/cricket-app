import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type {
  DocumentBucket,
  Match,
  Player,
  Team,
  Tournament,
} from "./domain";
import {
  deleteDocument,
  listDocuments,
  replaceDocuments,
  saveDocument,
} from "./storage";

interface AppData {
  players: Player[];
  teams: Team[];
  tournaments: Tournament[];
  matches: Match[];
}

interface DataContextValue extends AppData {
  ready: boolean;
  error: string | null;
  save: <T extends Player | Team | Tournament | Match>(
    bucket: DocumentBucket,
    document: T,
  ) => Promise<void>;
  replaceTeams: (teams: Team[]) => Promise<void>;
  remove: (bucket: DocumentBucket, id: string) => Promise<void>;
}

const emptyData: AppData = {
  players: [],
  teams: [],
  tournaments: [],
  matches: [],
};

const DataContext = createContext<DataContextValue | null>(null);

export function DataProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<AppData>(emptyData);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      listDocuments<Player>("players"),
      listDocuments<Team>("teams"),
      listDocuments<Tournament>("tournaments"),
      listDocuments<Match>("matches"),
    ])
      .then(([players, teams, tournaments, matches]) => {
        if (active) setData({ players, teams, tournaments, matches });
      })
      .catch((cause: unknown) => {
        if (active) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not read the local database.",
          );
        }
      })
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const save = useCallback(
    async <T extends Player | Team | Tournament | Match>(
      bucket: DocumentBucket,
      document: T,
    ) => {
      await saveDocument(bucket, document);
      setData((current) => {
        const collection = current[bucket] as Array<T>;
        const index = collection.findIndex(
          (item) => item._id === document._id,
        );
        const next = collection.slice();
        if (index === -1) next.push(document);
        else next[index] = document;
        return { ...current, [bucket]: next };
      });
      setError(null);
    },
    [],
  );

  const remove = useCallback(async (bucket: DocumentBucket, id: string) => {
    await deleteDocument(bucket, id);
    setData((current) => ({
      ...current,
      [bucket]: current[bucket].filter((item) => item._id !== id),
    }));
    setError(null);
  }, []);

  const replaceTeams = useCallback(async (teams: Team[]) => {
    await replaceDocuments("teams", teams);
    setData((current) => ({ ...current, teams }));
    setError(null);
  }, []);

  return (
    <DataContext.Provider value={{ ...data, ready, error, save, replaceTeams, remove }}>
      {children}
    </DataContext.Provider>
  );
}

export function useAppData(): DataContextValue {
  const value = useContext(DataContext);
  if (!value) throw new Error("useAppData must be used inside DataProvider.");
  return value;
}
