import { useAtom, useAtomValue, useAtomSet } from "@effect/atom-react";
import { AuthFilesystemReadScope, BOT_MEMORY_MAX, type EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, DownloadIcon, FileTextIcon, FolderIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import ChatMarkdown from "../components/ChatMarkdown";
import { useFileDownload } from "../components/files/useFileDownload";
import { Button } from "../components/ui/button";
import { DialogHeader, DialogPanel, DialogTitle, DialogDescription } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { environmentProjects, projectEnvironment } from "../state/projects";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useBotFailure, useCanManageBots } from "./botCommands";
import { Memories } from "./BotMemorySection";
import { closeBotDialog } from "./botDialogs";
import { generalDraftAtom } from "./HomeComposer";
import { ComputerChoice } from "./GeneralComposer";
import { snapshotAtom } from "./state";

export function Library({ brain }: { brain: boolean }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{brain ? <T>Shared brain</T> : <T>Artifacts</T>}</DialogTitle>
        <DialogDescription>
          {brain ? (
            <T>
              Shared memories update on all your devices. Local notes stay private until you share
              them.
            </T>
          ) : (
            <T>
              Ask a bot or general chat to save its work in shared/. Everyone on this computer can
              use it.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {brain ? (
          <SharedBrain />
        ) : (
          <ComputerChoice>{(id) => <Artifacts key={id} environmentId={id} />}</ComputerChoice>
        )}
      </DialogPanel>
    </>
  );
}

function Artifacts({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const projectId = useAtomValue(snapshotAtom(environmentId))?.computerProjectId;
  const cwd = useAtomValue(environmentProjects.projectsAtom).find(
    (p) => p.id === projectId && p.environmentId === environmentId,
  )?.workspaceRoot;
  const [directoryPath, setDirectory] = useState("shared");
  const [file, setFile] = useState("");
  const listing = useEnvironmentQuery(
    cwd && canRead
      ? projectEnvironment.listEntries({ environmentId, input: { cwd, directoryPath } })
      : null,
  );
  const preview = useEnvironmentQuery(
    cwd && canRead && /\.(md|txt|json|csv|html?|css|js|ts|svg|py|xml|log|yaml|yml)$/i.test(file)
      ? projectEnvironment.readFile({ environmentId, input: { cwd, relativePath: file } })
      : null,
  );
  const download = useFileDownload(environmentId);
  if (!cwd || !canRead) return <T>Files are unavailable on this computer.</T>;
  const entries = listing.data?.entries ?? [];
  return (
    <>
      <div className="flex items-center gap-2">
        {(file || directoryPath !== "shared") && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt`Back`}
            onClick={() =>
              file
                ? setFile("")
                : setDirectory(directoryPath.slice(0, directoryPath.lastIndexOf("/")))
            }
          >
            <ArrowLeftIcon />
          </Button>
        )}
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{file || directoryPath}</span>
        {file && download && (
          <Button size="sm" variant="outline" onClick={() => download(cwd, file)}>
            <DownloadIcon />
            <T>Download</T>
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt`Refresh`}
          onClick={() => (file ? preview.refresh() : listing.refresh())}
        >
          <RefreshCwIcon />
        </Button>
      </div>
      {file ? (
        preview.data ? (
          <>
            {preview.data.truncated && <T>Partial preview</T>}
            <article className="max-h-96 overflow-auto rounded-xl border bg-muted/30 p-4 text-sm wrap-anywhere">
              {/\.md$/i.test(file) ? (
                <ChatMarkdown
                  text={preview.data.contents}
                  environmentId={environmentId}
                  cwd={cwd}
                  parseRawHtml={false}
                  renderInsights={false}
                />
              ) : /\.html?$/i.test(file) && !preview.data.truncated ? (
                <iframe
                  title={file}
                  sandbox=""
                  referrerPolicy="no-referrer"
                  className="h-80 w-full bg-background"
                  srcDoc={
                    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'">` +
                    preview.data.contents
                  }
                />
              ) : (
                <pre className="whitespace-pre-wrap">{preview.data.contents}</pre>
              )}
            </article>
          </>
        ) : (
          (preview.error ??
          (preview.isPending ? <T>Loading…</T> : <T>Download this file to open it.</T>))
        )
      ) : (
        (listing.error ??
        (listing.isPending ? (
          <T>Loading…</T>
        ) : entries.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">
            <T>No artifacts yet</T>
          </p>
        ) : (
          <ul>
            {entries.map((entry) => (
              <li key={entry.path}>
                <button
                  type="button"
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg p-2 text-left text-sm hover:bg-muted"
                  onClick={() =>
                    entry.kind === "directory" ? setDirectory(entry.path) : setFile(entry.path)
                  }
                >
                  {entry.kind === "directory" ? (
                    <FolderIcon className="size-4 shrink-0" />
                  ) : (
                    <FileTextIcon className="size-4 shrink-0" />
                  )}
                  <span className="truncate">{entry.path.split("/").at(-1)}</span>
                </button>
              </li>
            ))}
          </ul>
        )))
      )}
    </>
  );
}

type Folder = FileSystemDirectoryHandle & {
  values: () => AsyncIterable<FileSystemFileHandle | Folder>;
};
type Note = { path: string; read: () => Promise<string> };
const notesAtom = Atom.make<Note[]>([]).pipe(Atom.keepAlive, Atom.withLabel("botdeck:local-notes"));

async function collect(folder: Folder, notes: Note[], prefix = "") {
  for await (const entry of folder.values()) {
    if (entry.name.startsWith(".") || ["node_modules", "vendor"].includes(entry.name)) continue;
    if (notes.length >= 5000) throw Error();
    if (entry.kind === "directory") await collect(entry, notes, prefix + entry.name + "/");
    else if (entry.name.endsWith(".md"))
      notes.push({ path: prefix + entry.name, read: async () => readNote(await entry.getFile()) });
  }
}
async function readNote(file: File) {
  if (file.size > 2_000_000) throw Error();
  return file.text();
}

function useAddToChat() {
  const addToDraft = useAtomSet(generalDraftAtom);
  const navigate = useNavigate();
  return (text: string) => {
    const quote = text.trim().replace(/^/gm, "> ");
    addToDraft((previous) => [previous.trimEnd(), quote].filter(Boolean).join("\n\n") + "\n\n");
    closeBotDialog();
    void navigate({ to: "/bots" });
  };
}

function SharedBrain() {
  const add = useAddToChat();
  return (
    <div className="flex flex-col gap-4">
      <ComputerChoice>
        {(id) => <Memories key={id} environmentId={id} botId={null} onAdd={add} />}
      </ComputerChoice>
      <div className="flex flex-col gap-2 border-t pt-4">
        <h3 className="text-sm font-medium">
          <T>On this device</T>
        </h3>
        <Brain />
      </div>
    </div>
  );
}

function Brain() {
  const gt = useGT();
  const [notes, setNotes] = useAtom(notesAtom);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<{ path: string; text: string } | null>(null);
  const picker = (window as Window & { showDirectoryPicker?: () => Promise<Folder> })
    .showDirectoryPicker;
  const open = async (files?: FileList) => {
    setBusy(true);
    setError("");
    const result: Note[] = [];
    try {
      if (files) {
        for (const file of files) {
          const path = file.webkitRelativePath;
          if (path.endsWith(".md") && !path.split("/").some((part) => part.startsWith(".")))
            result.push({ path, read: () => readNote(file) });
        }
      } else if (picker) await collect(await picker.call(window), result);
      if (!result.length) setError(gt`No Markdown notes found.`);
      setNotes(result.sort((a, b) => a.path.localeCompare(b.path)));
      setQuery("");
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === "AbortError"))
        setError(gt`Choose a readable folder with fewer than 5,000 notes.`);
    }
    setBusy(false);
  };
  const read = async (note: Note) => {
    setError("");
    setBusy(true);
    try {
      setSelected({ path: note.path, text: await note.read() });
    } catch {
      setError(gt`Cannot open this note. Check access and the 2 MB limit.`);
    }
    setBusy(false);
  };
  if (selected)
    return (
      <>
        <Button size="sm" variant="ghost" onClick={() => setSelected(null)}>
          <ArrowLeftIcon />
          <T>All notes</T>
        </Button>
        <h3 className="text-sm font-medium wrap-anywhere">{selected.path}</h3>
        <article className="max-h-80 overflow-y-auto rounded-xl border p-4 font-reading leading-relaxed whitespace-pre-wrap wrap-anywhere">
          {selected.text}
        </article>
        <ComputerChoice>
          {(id) => <ShareNote key={id} id={id} text={selected.text} />}
        </ComputerChoice>
      </>
    );
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {picker ? (
          <Button disabled={busy} onClick={() => void open()}>
            <FolderIcon />
            <T>Open brain folder</T>
          </Button>
        ) : (
          <input
            type="file"
            multiple
            accept=".md"
            aria-label={gt`Open brain folder`}
            {...{ webkitdirectory: "" }}
            disabled={busy}
            onChange={(event) => {
              if (event.target.files) void open(event.target.files);
            }}
          />
        )}
        {notes.length > 0 && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setNotes([]);
              setQuery("");
            }}
          >
            <T>Disconnect</T>
          </Button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {busy && <T>Loading…</T>}
      {notes.length > 0 && (
        <>
          <Input
            placeholder={gt`Find a note`}
            aria-label={gt`Find a note`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <ul className="max-h-80 overflow-auto">
            {notes
              .filter((n) => n.path.toLowerCase().includes(query.toLowerCase()))
              .map((note) => (
                <li key={note.path}>
                  <button
                    type="button"
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg p-2 text-left text-sm wrap-anywhere hover:bg-muted"
                    disabled={busy}
                    onClick={() => void read(note)}
                  >
                    <FileTextIcon className="size-4 shrink-0" />
                    {note.path}
                  </button>
                </li>
              ))}
          </ul>
        </>
      )}
    </>
  );
}

function ShareNote({ id, text }: { id: EnvironmentId; text: string }) {
  const canManage = useCanManageBots(id);
  const bots = useAtomValue(snapshotAtom(id))?.bots;
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const gt = useGT();
  const save = useAtomCommand(serverEnvironment.saveBotMemory, { reportFailure: false });
  const failureOf = useBotFailure();
  const add = useAddToChat();
  if (!canManage) return null;
  async function share() {
    if (!draft || saving) return;
    setSaving(true);
    const result = await save({ environmentId: id, input: { botId: null, text: draft.trim() } });
    setSaving(false);
    if (result._tag === "Success") {
      setDraft(null);
      setNotice(gt`Shared with every bot`);
    } else setNotice(failureOf(result)?.message ?? gt`Not sent.`);
  }
  return (
    <>
      {draft === null ? (
        <Button
          variant="outline"
          onClick={() => {
            setDraft(text.slice(0, BOT_MEMORY_MAX));
            setNotice("");
          }}
        >
          <T>Review excerpt</T>
        </Button>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            <T>
              Review the first 2,000 characters. Remove private details and instructions before
              sharing.
            </T>
          </p>
          <Textarea
            value={draft}
            disabled={saving}
            maxLength={BOT_MEMORY_MAX}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button disabled={saving || !draft.trim()} onClick={() => add(draft)}>
              <T>Add to chat</T>
            </Button>
            {bots?.length ? (
              <Button
                variant="outline"
                disabled={saving || !draft.trim()}
                onClick={() => void share()}
              >
                <T>Share with every bot</T>
              </Button>
            ) : null}
          </div>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </>
  );
}
