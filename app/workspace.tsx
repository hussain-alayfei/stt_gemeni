"use client";

import { memo, useEffect, useRef, useState, type MouseEvent } from "react";
import { usePathname } from "next/navigation";
import UsageView from "./usage-view";
import ParticleField from "./particle-field";

const DIRECT_EXTENSIONS = new Set([
  "wav", "mp3", "aiff", "aif", "aac", "ogg", "flac", "mpeg",
  "m4a", "opus", "webm", "l16", "alaw", "mulaw",
]);

const VIDEO_EXTENSIONS = new Set([
  "mp4", "mov", "m4v", "mkv", "avi", "3gp",
]);

const MAX_SERVER_BYTES = 4 * 1024 * 1024;
const MAX_CONCURRENT = 3;
const THEME_KEY = "stt-theme";
const USAGE_KEY = "stt-usage-v1";

type Stage = "idle" | "queued" | "converting" | "uploading" | "done" | "error";
type ThemeMode = "light" | "dark" | "system";
type HealthState = "checking" | "connected" | "error";

type AudioItem = {
  id: string;
  file: File;
  stage: Stage;
  progress: number;
  transcript: string;
  error: string;
  copied: boolean;
  copyFailed?: boolean;
  segmentText?: string;
  chunks?: File[];
  completedParts?: string[];
  nextPart?: number;
  splitsUsed?: number;
};

type HealthInfo = {
  state: HealthState;
  latencyMs?: number;
};

type UsagePayload = {
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
  costUsd?: number;
};

type UsageEntry = {
  id: string;
  createdAt: string;
  fileName: string;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  totalTokens: number;
  costUsd: number;
};

function extensionOf(name: string) {
  const part = name.split(".").pop()?.toLowerCase();
  return part && part !== name.toLowerCase() ? part : "";
}

function humanSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function fileKey(file: File) {
  return JSON.stringify([file.name, file.size, file.lastModified, file.type]);
}

function itemId(file: File) {
  return `${file.name}-${file.size}-${file.lastModified}-${crypto.randomUUID()}`;
}

function isVideoFile(file: File) {
  return file.type.startsWith("video/") || VIDEO_EXTENSIONS.has(extensionOf(file.name));
}

function needsConversion(file: File) {
  return isVideoFile(file) || !DIRECT_EXTENSIONS.has(extensionOf(file.name)) || file.size > MAX_SERVER_BYTES;
}

function applyTheme(mode: ThemeMode) {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const resolved = mode === "system" ? (media.matches ? "dark" : "light") : mode;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}

// Let each paragraph choose its own base direction without modifying copied text.
function paragraphDirection(text: string): "rtl" | "ltr" | "auto" {
  let rtl = 0;
  let ltr = 0;
  for (const letter of text.match(/\p{Letter}/gu) || []) {
    if (/[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(letter)) rtl++;
    else ltr++;
  }
  return rtl || ltr ? (rtl > ltr ? "rtl" : "ltr") : "auto";
}

const TranscriptText = memo(function TranscriptText({ text }: { text: string }) {
  return <div className="transcript">{text.split(/\r\n|\r|\n/).map((line, index) => (
    <div className="transcriptLine" dir={paragraphDirection(line)} key={index}>{line || "\u00a0"}</div>
  ))}</div>;
});

function ProcessingLoader({ small = false }: { small?: boolean }) {
  return <span className={`processingLoader${small ? " processingLoaderSmall" : ""}`} aria-hidden="true"><svg viewBox="0 0 48 48" fill="none"><circle cx="24" cy="24" r="19" className="loaderTrack"/><path d="M24 5a19 19 0 0 1 19 19" className="loaderArc"/><path d="M24 43A19 19 0 0 1 5 24" className="loaderArcSecondary"/></svg></span>;
}

function recordUsage(fileName: string, usage?: UsagePayload) {
  if (!usage) return;

  const entry: UsageEntry = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    fileName,
    inputTokens: Number(usage.inputTokens) || 0,
    outputTokens: Number(usage.outputTokens) || 0,
    thoughtTokens: Number(usage.thoughtTokens) || 0,
    totalTokens: Number(usage.totalTokens) || 0,
    costUsd: Number(usage.costUsd) || 0,
  };

  try {
    const stored = localStorage.getItem(USAGE_KEY);
    const current = stored ? JSON.parse(stored) : [];
    const entries = Array.isArray(current) ? current : [];
    localStorage.setItem(USAGE_KEY, JSON.stringify([...entries, entry].slice(-1000)));
    window.dispatchEvent(new Event("stt-usage-updated"));
  } catch {
    // Usage tracking must never block transcription.
  }
}

export default function Workspace() {
  const pathname = usePathname();
  const showUsage = pathname === "/usage" || pathname === "/usage/";
  function switchTab(event: MouseEvent<HTMLAnchorElement>, href: "/" | "/usage") {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (pathname !== href) window.history.pushState(null, "", href);
  }
  const inputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<AudioItem[]>([]);
  const [dragging, setDragging] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [batchIds, setBatchIds] = useState<string[]>([]);
  const processingLock = useRef(false);
  const loadedKeys = useRef(new Set<string>());
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const selectAllRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = selectedIds.length > 0 && selectedIds.length < items.length;
  }, [selectedIds.length, items.length]);
  const [uploadNotice, setUploadNotice] = useState("");
  const [copyAllStatus, setCopyAllStatus] = useState<"idle" | "copied" | "error">("idle");
  const copyAllTimer = useRef<number | undefined>(undefined);
  const copyTimers = useRef(new Map<string, number>());

  useEffect(() => () => {
    window.clearTimeout(copyAllTimer.current);
    copyTimers.current.forEach((timer) => window.clearTimeout(timer));
  }, []);
  const [theme, setTheme] = useState<ThemeMode | null>(null);
  const [health, setHealth] = useState<HealthInfo>({ state: "checking" });

  useEffect(() => {
    const saved = localStorage.getItem(THEME_KEY);
    const initial: ThemeMode = saved === "light" || saved === "dark" || saved === "system" ? saved : "system";
    setTheme(initial);
    applyTheme(initial);
  }, []);

  useEffect(() => {
    if (theme === null) return;
    applyTheme(theme);
    localStorage.setItem(THEME_KEY, theme);

    if (theme !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = () => applyTheme("system");
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, [theme]);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    let lastCheck = 0;
    const controller = new AbortController();

    async function checkHealth() {
      if (!active || inFlight || document.hidden || Date.now() - lastCheck < 60_000) return;
      inFlight = true;
      lastCheck = Date.now();
      try {
        const response = await fetch("/api/health", { signal: controller.signal });
        const data = await response.json();
        if (!active) return;
        setHealth({
          state: response.ok && data.ok ? "connected" : "error",
          latencyMs: typeof data.latencyMs === "number" ? data.latencyMs : undefined,
        });
      } catch {
        if (active) setHealth({ state: "error" });
      } finally {
        inFlight = false;
      }
    }

    void checkHealth();
    const timer = window.setInterval(checkHealth, 60_000);
    document.addEventListener("visibilitychange", checkHealth);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", checkHealth);
    };
  }, []);

  function updateItem(id: string, patch: Partial<AudioItem>) {
    setItems((current) => {
      const index = current.findIndex((item) => item.id === id);
      if (index < 0) return current;
      const item = current[index];
      if ((Object.keys(patch) as (keyof AudioItem)[]).every((key) => Object.is(item[key], patch[key]))) return current;
      const next = current.slice();
      next[index] = { ...item, ...patch };
      return next;
    });
  }

  function addFiles(fileList: FileList | File[]) {
    const incoming = Array.from(fileList);
    if (!incoming.length) return;

    const unique = incoming.filter((file) => {
      const key = fileKey(file);
      if (loadedKeys.current.has(key)) return false;
      loadedKeys.current.add(key);
      return true;
    });
    const skipped = incoming.length - unique.length;
    setUploadNotice(skipped ? `${skipped} duplicate ${skipped === 1 ? "file" : "files"} skipped. Existing results kept.` : "");
    const next = unique.map((file) => ({
      id: itemId(file),
      file,
      stage: "idle" as Stage,
      progress: 0,
      transcript: "",
      error: "",
      copied: false,
      segmentText: "",
      completedParts: [],
      nextPart: 0,
      splitsUsed: 0,
    }));

    if (!next.length) return;
    setItems((current) => [...current, ...next]);
    setSelectedIds((current) => [...current, ...next.map((item) => item.id)]);
    // Load only the processing code that the newly added files need.
    void import("./transcription-client").catch(() => undefined);
    if (unique.some(needsConversion)) void import("./media-processing").catch(() => undefined);
  }

  function removeFiles(ids: string[]) {
    if (processingLock.current) return;
    const removing = new Set(ids);
    items.filter((item) => removing.has(item.id)).forEach((item) => loadedKeys.current.delete(fileKey(item.file)));
    setItems((current) => current.filter((item) => !removing.has(item.id)));
    setSelectedIds((current) => current.filter((id) => !removing.has(id)));
    setUploadNotice("");
  }

  function removeItem(id: string) {
    removeFiles([id]);
  }

  function clearAll() {
    if (processingLock.current) return;
    loadedKeys.current.clear();
    setItems([]);
    setSelectedIds([]);
    setUploadNotice("");
  }

  function toggleSelected(id: string) {
    setSelectedIds((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  }

  async function processOne(item: AudioItem) {
    if (item.stage === "done") return;
    const { id, file } = item;
    updateItem(id, { stage: "uploading", error: "", copied: false, segmentText: "Starting" });
    try {
      let chunks = item.chunks;
      if (!chunks) {
        if (needsConversion(file)) {
          updateItem(id, { stage: "converting", progress: 0, segmentText: "Preparing audio" });
          const { prepareMedia } = await import("./media-processing");
          chunks = await prepareMedia(file, (progress) => updateItem(id, { progress }));
        } else {
          chunks = [file];
        }
        if (!chunks.length) throw new Error("No audio could be extracted from this file.");
        // Cache the extracted audio in memory so a retry never re-processes a
        // 250 MB video or resends already-completed parts.
        updateItem(id, { chunks, completedParts: [], nextPart: 0 });
      }

      const transcripts = [...(item.completedParts || [])];
      const startAt = Math.min(item.nextPart || 0, chunks.length);
      const { transcribeChunk, TranscriptionError } = await import("./transcription-client");
      let splitsUsed = item.splitsUsed || 0;
      for (let index = startAt; index < chunks.length; index++) {
        const audio = chunks[index];
        if (audio.size > MAX_SERVER_BYTES) throw new Error("An extracted audio part exceeds the upload limit.");
        const label = `Part ${index + 1} / ${chunks.length}`;
        updateItem(id, {
          stage: "uploading",
          segmentText: label,
          progress: Math.round((index / chunks.length) * 100),
        });
        let result;
        try {
          result = await transcribeChunk(
            audio,
            (status) => updateItem(id, { segmentText: `${label} · ${status}` }),
            (usage) => recordUsage(`${file.name} / ${index + 1}`, usage),
          );
        } catch (error) {
          // A model can return an empty transcript for a longer section.
          // Split that specific AAC section at a frame boundary; preserve
          // every earlier successful section and avoid re-processing video.
          if (error instanceof TranscriptionError &&
              error.code === "EMPTY_TRANSCRIPT" &&
              splitsUsed < 2) {
            const { splitAacPart } = await import("./media-processing");
            const halves = await splitAacPart(audio);
            if (halves) {
              chunks = [...chunks.slice(0, index), ...halves, ...chunks.slice(index + 1)];
              splitsUsed++;
              updateItem(id, { chunks, splitsUsed, segmentText: `Splitting part ${index + 1}` });
              index--;
              continue;
            }
          }
          throw error;
        }
        transcripts[index] = result.transcript;
        // Publish partial output immediately, then advance the checkpoint.
        // Re-pressing Transcribe after failure resumes from that checkpoint.
        updateItem(id, {
          completedParts: [...transcripts],
          nextPart: index + 1,
          transcript: transcripts.filter(Boolean).join("\n\n"),
          progress: Math.round(((index + 1) / chunks.length) * 100),
        });
      }

      updateItem(id, {
        stage: "done",
        segmentText: "",
        progress: 100,
        chunks: undefined,
      });
      setSelectedIds((current) => current.filter((value) => value !== id));
    } catch (err) {
      updateItem(id, {
        stage: "error",
        segmentText: "",
        error: err instanceof Error ? err.message : "Could not process this file.",
      });
    }
  }

  async function transcribeAll() {
    if (processingLock.current) return;
    const queue = items.filter((item) => (item.stage === "idle" || item.stage === "error") && selectedIds.includes(item.id));
    if (!queue.length) return;
    processingLock.current = true;
    setProcessing(true);
    const queuedIds = new Set(queue.map((item) => item.id));
    setBatchIds([...queuedIds]);
    setItems((current) => current.map((item) => queuedIds.has(item.id) ? { ...item, stage: "queued", error: "" } : item));
    let cursor = 0;
    async function worker() {
      while (true) {
        const index = cursor++;
        if (index >= queue.length) return;
        await processOne(queue[index]);
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT, queue.length) }, () => worker()));
    } finally {
      processingLock.current = false;
      setProcessing(false);
    }
  }

  async function copyTranscript(item: AudioItem) {
    if (!item.transcript) return;
    window.clearTimeout(copyTimers.current.get(item.id));
    try {
      await navigator.clipboard.writeText(item.transcript);
      updateItem(item.id, { copied: true, copyFailed: false });
    } catch {
      updateItem(item.id, { copied: false, copyFailed: true });
    }
    copyTimers.current.set(item.id, window.setTimeout(() => {
      updateItem(item.id, { copied: false, copyFailed: false });
      copyTimers.current.delete(item.id);
    }, 2500));
  }

  function downloadTranscript(item: AudioItem) {
    const blob = new Blob([item.transcript], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${item.file.name.replace(/\.[^.]+$/, "") || "transcript"}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function combinedTranscripts() {
    return items.filter((item) => item.transcript)
      .map((item) => `===== ${item.file.name} =====\n\n${item.transcript}`)
      .join("\n\n\n");
  }

  async function copyAll() {
    const available = items.filter((item) => item.transcript);
    if (!available.length) return;
    const text = available.length === 1 ? available[0].transcript : combinedTranscripts();
    window.clearTimeout(copyAllTimer.current);
    try {
      await navigator.clipboard.writeText(text);
      setCopyAllStatus("copied");
    } catch {
      setCopyAllStatus("error");
    }
    copyAllTimer.current = window.setTimeout(() => setCopyAllStatus("idle"), 2500);
  }

  function downloadAll() {
    const combined = combinedTranscripts();
    if (!combined) return;

    const blob = new Blob([combined], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "all-transcripts.txt";
    link.click();
    URL.revokeObjectURL(url);
  }

  const completedItems = items.filter((item) => item.transcript);
  const completedCount = items.filter((item) => item.stage === "done").length;
  const batchItems = items.filter((item) => batchIds.includes(item.id));
  const batchDone = batchItems.filter((item) => item.stage === "done").length;
  const batchProgress = batchItems.length ? Math.round(batchDone / batchItems.length * 100) : 0;
  const pending = items.filter((item) => (item.stage === "idle" || item.stage === "error") && selectedIds.includes(item.id));
  const groups: { title: string; key: string; stages: Stage[] }[] = [
    { title: "Processing", key: "active", stages: ["converting", "uploading"] },
    { title: "Queued", key: "queued", stages: ["queued"] },
    { title: "Ready to transcribe", key: "ready", stages: ["idle"] },
    { title: "Needs retry", key: "failed", stages: ["error"] },
    { title: "Completed", key: "done", stages: ["done"] },
  ];
  const activeCount = items.filter((item) => item.stage === "converting" || item.stage === "uploading").length;
  const waitingCount = items.filter((item) => item.stage === "idle" || item.stage === "queued").length;
  const failedCount = items.filter((item) => item.stage === "error").length;
  const healthLabel = health.state === "connected"
    ? `API connected${health.latencyMs ? ` · ${health.latencyMs} ms` : ""}`
    : health.state === "checking"
      ? "Checking API"
      : "API unavailable";

  if (pathname !== "/" && pathname !== "/usage" && pathname !== "/usage/") return null;
  return (
    <main className="shell persistentShell">
      <header className="topbar">
        <div className="brandArea">
          <div className="brand">Speech to Text</div>
          <div className={`healthStatus ${health.state}`} title={healthLabel} aria-label={healthLabel}>
            <span className="statusDot" />
            <span>{health.state === "connected" ? "Connected" : health.state === "checking" ? "Checking" : "Offline"}{health.state === "connected" && health.latencyMs !== undefined && <span className="healthLatency"> · {health.latencyMs} ms</span>}</span>
          </div>
        </div>

        <nav className="pageNav" aria-label="Pages">
            <a className={`navLink${!showUsage ? " active" : ""}`} href="/" aria-current={!showUsage ? "page" : undefined} onClick={(event) => switchTab(event, "/")}>Transcribe</a>
            <a className={`navLink${showUsage ? " active" : ""}`} href="/usage" aria-current={showUsage ? "page" : undefined} onClick={(event) => switchTab(event, "/usage")}>Usage</a>
        </nav>
        <div className="topbarActions">
          <div className="themeSwitch" role="group" aria-label="Color theme">
            {(["light", "dark", "system"] as ThemeMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                className={theme === mode ? "active" : ""}
                aria-pressed={theme === mode}
                onClick={() => setTheme(mode)}
              >
                {mode[0].toUpperCase() + mode.slice(1)}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="appView" hidden={showUsage}>
      <section className="intro">
        <h1>Audio to text</h1>
        <p>Upload audio or video and transcribe it.</p>
      </section>

      <section className="workspace">
        <div className="leftPane">
          <section className="card">
            <input
              ref={inputRef}
              className="hiddenInput"
              type="file"
              multiple
              accept="audio/*,video/mp4,video/quicktime,video/x-m4v,.mp4,.mov,.m4v,.mkv,.avi,.3gp,.amr,.wma,.caf,.ape,.ac3,.mka"
              onChange={(event) => {
                if (event.target.files) addFiles(event.target.files);
                event.target.value = "";
              }}
            />

            <button
              type="button"
              className={`dropzone ${dragging ? "dragging" : ""}`}
              onClick={() => inputRef.current?.click()}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                addFiles(event.dataTransfer.files);
              }}
            >
              <span className="uploadIcon" aria-hidden="true"><svg width="34" height="34" viewBox="0 0 36 36" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 25v5h26v-5M18 24V6m-7 7 7-7 7 7"/><path d="M5 20h4m18 0h4"/></svg></span>
              <strong>Add media</strong>
              <span className="dropHint">Drop files here or browse</span>
              <span className="formats">MP3 · WAV · M4A · MP4 · MOV · OGG · FLAC · WEBM · more</span>
            </button>

            {uploadNotice && <p className="uploadNotice" role="status">{uploadNotice}</p>}
            {items.length > 0 && (
              <>
                <div className="queueSummary" aria-label="File status summary">
                  <span><strong>{waitingCount}</strong> Waiting</span>
                  <span className="activeSummary"><strong>{activeCount}</strong> Processing</span>
                  <span className="successText"><strong>{completedCount}</strong> Done</span>
                  {failedCount > 0 && <span className="errorText"><strong>{failedCount}</strong> Failed</span>}
                </div>
                <div className="queueToolbar">
                  <label className="selectAll">
                    <input ref={selectAllRef} type="checkbox" checked={selectedIds.length === items.length} disabled={processing} onChange={() => setSelectedIds(selectedIds.length === items.length ? [] : items.map((item) => item.id))} />
                    {selectedIds.length ? `${selectedIds.length} selected` : "Select all"}
                  </label>
                  <div className="queueTools">
                    <button type="button" disabled={processing || !selectedIds.length} onClick={() => removeFiles(selectedIds)}>Delete selected</button>
                    <button type="button" disabled={processing} onClick={clearAll}>Clear all</button>
                  </div>
                </div>
                <div className="queueList">
                  {groups.map((group) => {
                    const entries = items.filter((item) => group.stages.includes(item.stage));
                    if (!entries.length) return null;
                    return (
                      <section className={`queueGroup group-${group.key}`} key={group.key}>
                        <h3 className="queueGroupTitle"><span>{group.title}</span><span>{entries.length}</span></h3>
                        {entries.map((item) => (
                          <div className={`queueItem fadeItem ${selectedIds.includes(item.id) ? "selected" : ""}`} key={item.id}>
                            <input className="fileCheckbox" type="checkbox" checked={selectedIds.includes(item.id)} disabled={processing} onChange={() => toggleSelected(item.id)} aria-label={`Select ${item.file.name}`} />
                            <div className="queueMain">
                              <strong title={item.file.name}><bdi>{item.file.name}</bdi></strong>
                              <span>{humanSize(item.file.size)} · {item.stage === "done" ? "Transcribed" : item.stage === "queued" ? "Waiting for worker" : item.stage === "idle" ? "Not started" : item.stage === "converting" ? `Preparing audio · ${item.progress}%` : item.stage === "uploading" ? `${item.segmentText || "Transcribing"} · ${item.progress}%` : "Retry available"}</span>
                              {(item.stage === "converting" || item.stage === "uploading") && <div className="progressTrack queueProgress" role="progressbar" aria-label={`Progress for ${item.file.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={item.progress}><div className="progressBar" style={{ width: `${item.progress}%` }} /></div>}
                              {item.error && <div className="queueError">{item.error}</div>}
                            </div>
                            {item.stage === "done" && <span className="fileCheck" aria-label="Completed">✓</span>}
                            {!processing && <button type="button" className="removeButton" onClick={() => removeItem(item.id)} aria-label={`Remove ${item.file.name}`}>×</button>}
                          </div>
                        ))}
                      </section>
                    );
                  })}
                </div>
              </>
            )}
            <button className="primaryButton" type="button" disabled={!pending.length || processing} onClick={transcribeAll}>
              {processing ? <span className="buttonProcessing"><ProcessingLoader small />Transcribing…</span> : pending.length ? `${pending.some((item) => item.stage === "error") ? "Process / resume" : "Transcribe"} ${pending.length} selected` : items.some((item) => item.stage === "idle" || item.stage === "error") ? "Select files to transcribe" : items.length ? "All done" : "Transcribe"}
            </button>
            {completedCount > 0 && <p className="queueHint">Completed files are skipped automatically.</p>}
          </section>
        </div>

        <div className="rightPane">
          <section className="resultsPanel">
            <div className="batchHeader">
              <div>
                <span className="resultLabel">Results</span>
                <h2>{completedItems.length ? `${completedCount} of ${items.length} complete` : "Transcripts"}</h2>
              </div>
              {completedItems.length > 0 && (
                <div className="batchActions">
                  <button type="button" className="downloadAllButton" onClick={downloadAll}>Download all</button>
                  <button type="button" className="downloadAllButton copyAllButton" data-copy-state={copyAllStatus} onClick={copyAll}>
                    {copyAllStatus === "copied" ? <><span aria-hidden="true">✓</span> Copied</> : copyAllStatus === "error" ? "Try again" : "Copy all"}
                  </button>
                  <span className="copyStatus" role="status">{copyAllStatus === "copied" ? "All available transcripts copied" : copyAllStatus === "error" ? "Could not copy transcripts. Please try again." : ""}</span>
                </div>
              )}
            </div>

            {!completedItems.length && (
              <div className="emptyState">
                {processing ? (
                  <div className="particleProcessing" role="status">
                    <ParticleField active={!showUsage} />
                    <div className="particleCaption"><div><strong>Transcribing audio</strong><span>{batchDone} of {batchItems.length} files complete</span></div><span className="particlePercent" title="Percentage of files completed">{batchProgress}%</span></div>
                  </div>
                ) : "Transcripts appear here."}
              </div>
            )}

            {processing && completedItems.length > 0 && <div className="processingStatus compactParticleStatus" role="status"><ParticleField active={!showUsage} compact /><span>Transcribing · {batchDone} of {batchItems.length} files complete</span><span className="compactPercent">{batchProgress}%</span></div>}
            <div className="resultsList">
              {completedItems.map((item) => (
                <section className="resultCard fadeItem" key={`result-${item.id}`}>
                  <div className="resultHeader">
                    <div className="resultIdentity"><span className="resultNumber">{String(items.indexOf(item) + 1).padStart(2, "0")}</span><div className="resultName"><h2><bdi>{item.file.name}</bdi></h2><span className={item.stage === "done" ? "successText" : ""}>{item.stage === "done" ? "Complete" : "Partial transcript"} · {humanSize(item.file.size)}</span></div></div>
                    <div className="actions">
                      <button type="button" className="copyOneButton" data-copy-state={item.copied ? "copied" : item.copyFailed ? "error" : "idle"} onClick={() => copyTranscript(item)}>{item.copied ? <><span aria-hidden="true">✓</span> Copied</> : item.copyFailed ? "Try again" : "Copy"}</button>
                      <button type="button" onClick={() => downloadTranscript(item)}>Download</button>
                    </div>
                  </div>
                  <TranscriptText text={item.transcript} />
                </section>
              ))}
            </div>
          </section>
        </div>
      </section>

      <footer>MP4 audio extracted without re-encoding when supported · Large recordings split automatically</footer>
      </div>
      <div className="appView usageShell" hidden={!showUsage}>
        <UsageView active={showUsage} />
      </div>
    </main>
  );
}