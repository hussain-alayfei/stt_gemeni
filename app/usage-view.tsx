"use client";

import { memo, useEffect, useMemo, useState } from "react";

const USAGE_KEY = "stt-usage-v1";
const BALANCE_KEY = "stt-balance-v1";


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

type BalanceSnapshot = {
  amount: number;
  setAt: string;
};

function money(value: number, compact = false) {
  if (compact && value < 0.01) return `$${value.toFixed(6)}`;
  return `$${value.toFixed(2)}`;
}

const numberFormat = new Intl.NumberFormat("en-US");
const dayFormat = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" });
function number(value: number) {
  return numberFormat.format(value);
}

function localDay(date: Date) {
  if (!Number.isFinite(date.getTime())) return "unknown";
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

type UsageDay = { key: string; title: string; entries: UsageEntry[]; spend: number };
function groupUsage(entries: UsageEntry[]): UsageDay[] {
  const days = new Map<string, UsageDay>();
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const todayKey = localDay(today);
  const yesterdayKey = localDay(yesterday);
  const sorted = entries.slice().sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  for (const entry of sorted) {
    const date = new Date(entry.createdAt);
    const key = localDay(date);
    let day = days.get(key);
    if (!day) {
      const label = key === "unknown" ? "Unknown date" : dayFormat.format(date);
      const title = key === todayKey ? `Today · ${label}` : key === yesterdayKey ? `Yesterday · ${label}` : label;
      day = { key, title, entries: [], spend: 0 };
      days.set(key, day);
    }
    day.entries.push(entry);
    day.spend += entry.costUsd || 0;
  }
  return [...days.values()];
}

function loadUsage(): UsageEntry[] {
  try {
    const raw = localStorage.getItem(USAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadBalance(): BalanceSnapshot | null {
  try {
    const raw = localStorage.getItem(BALANCE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.amount !== "number" || typeof parsed?.setAt !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

function UsageView({ active }: { active: boolean }) {
  const [entries, setEntries] = useState<UsageEntry[]>([]);
  const [balance, setBalance] = useState<BalanceSnapshot | null>(null);
  const [balanceInput, setBalanceInput] = useState("");
  const [historyOpen, setHistoryOpen] = useState(true);
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!active) return;
    setEntries(loadUsage());
    const storedBalance = loadBalance();
    setBalance(storedBalance);
    if (storedBalance) setBalanceInput(String(storedBalance.amount));

    let frame = 0;
    const sync = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        setEntries(loadUsage());
      });
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === USAGE_KEY || event.key === null) sync();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("stt-usage-updated", sync);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("stt-usage-updated", sync);
    };
  }, [active]);

  const totals = useMemo(() => {
    return entries.reduce(
      (acc, entry) => ({
        requests: acc.requests + 1,
        inputTokens: acc.inputTokens + (entry.inputTokens || 0),
        outputTokens: acc.outputTokens + (entry.outputTokens || 0) + (entry.thoughtTokens || 0),
        totalTokens: acc.totalTokens + (entry.totalTokens || 0),
        spend: acc.spend + (entry.costUsd || 0),
      }),
      { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, spend: 0 },
    );
  }, [entries]);

  const spendSinceBalance = useMemo(() => {
    if (!balance) return 0;
    const start = new Date(balance.setAt).getTime();
    return entries.reduce((sum, entry) => {
      const created = new Date(entry.createdAt).getTime();
      return created >= start ? sum + (entry.costUsd || 0) : sum;
    }, 0);
  }, [entries, balance]);

  const remaining = balance ? Math.max(balance.amount - spendSinceBalance, 0) : null;
  const usedPercent = balance && balance.amount > 0
    ? Math.min(100, (spendSinceBalance / balance.amount) * 100)
    : 0;

  function saveBalance() {
    const amount = Number(balanceInput);
    if (!balanceInput.trim() || !Number.isFinite(amount) || amount < 0) return;
    const next = { amount, setAt: new Date().toISOString() };
    localStorage.setItem(BALANCE_KEY, JSON.stringify(next));
    setBalance(next);
  }

  function clearHistory() {
    if (!window.confirm("Clear the locally tracked usage history?")) return;
    localStorage.removeItem(USAGE_KEY);
    setEntries([]);
    setExpandedDays({});
  }

  const days = useMemo(() => groupUsage(entries), [entries]);
  const dayIsOpen = (key: string, index: number) => expandedDays[key] ?? index === 0;
  const allCollapsed = days.every((day, index) => !dayIsOpen(day.key, index));
  function toggleAllDays() {
    setExpandedDays(Object.fromEntries(days.map((day) => [day.key, allCollapsed])));
  }

  return (
    <>
      <section className="intro usageIntro">
        <h1>Usage</h1>
        <p>See what you have spent and your estimated remaining credit.</p>
      </section>

      <section className="usageGrid" aria-label="Usage overview">
        <article className="metricCard">
          <span>Estimated remaining</span>
          <strong>{remaining === null ? "—" : money(remaining)}</strong>
          <small>{balance ? "Based on your saved credit" : "Set credit below"}</small>
        </article>
        <article className="metricCard">
          <span>Total tracked spend</span>
          <strong>{money(totals.spend, true)}</strong>
          <small>Recorded on this browser</small>
        </article>
        <article className="metricCard">
          <span>API requests</span>
          <strong>{number(totals.requests)}</strong>
          <small>Includes recorded retries</small>
        </article>
      </section>

      <section className="usagePanel balancePanel">
        <div className="usagePanelHeader">
          <div><h2>Credit tracker</h2><p className="usageNote">{balance ? `${money(spendSinceBalance, true)} spent since your last credit update` : "Add your actual credit to estimate what remains."}</p></div>
        </div>
        {balance && <div className="balanceProgress" aria-label="Estimated credit used"><span style={{ width: `${usedPercent}%` }} /></div>}
        <details className="usageDetails" open={balance === null ? true : undefined}>
          <summary>Update credit / balance</summary>
          <div className="balanceForm">
            <label htmlFor="balance">Available credit from your billing account</label>
            <div><span>$</span><input id="balance" inputMode="decimal" type="number" min="0" step="0.01" placeholder="4.90" value={balanceInput} onChange={(event) => setBalanceInput(event.target.value)} /><button type="button" onClick={saveBalance}>Save credit</button></div>
          </div>
          <p className="usageNote">This starts a new local estimate from the amount you enter.</p>
        </details>
      </section>

      <section className="usagePanel historyPanel">
        <div className="usagePanelHeader historyHeader">
          <div>
            <span className="resultLabel">History</span>
            <h2>Request history</h2>
            <span className="historySubtitle">{number(entries.length)} requests · {number(days.length)} days</span>
          </div>
          <div className="historyActions">
            {entries.length > 0 && <button className="secondaryButton" type="button" onClick={clearHistory}>Clear local history</button>}
            <button className="secondaryButton" type="button" aria-expanded={historyOpen} aria-controls="request-history-body" onClick={() => setHistoryOpen((open) => !open)}>{historyOpen ? "Collapse" : "Expand"}</button>
          </div>
        </div>

        <div id="request-history-body" hidden={!historyOpen}>
          {days.length ? (
            <>
              <div className="historyTools"><span>Grouped by local date</span><button type="button" onClick={toggleAllDays}>{allCollapsed ? "Expand all days" : "Collapse all days"}</button></div>
              <div className="historyScroll" tabIndex={0} role="region" aria-label="Scrollable daily request history">
                {days.map((day, index) => {
                  const open = dayIsOpen(day.key, index);
                  return (
                    <section className="historyDay" key={day.key}>
                      <h3 className="historyDayHeading">
                        <button className="historyDayToggle" type="button" aria-expanded={open} aria-controls={`day-${day.key}`} onClick={() => setExpandedDays((current) => ({ ...current, [day.key]: !open }))}>
                          <span className="dayChevron" aria-hidden="true">›</span>
                          <span className="dayTitle">{day.title}</span>
                          <span className="dayCount">{number(day.entries.length)} {day.entries.length === 1 ? "request" : "requests"}</span>
                          <span className="daySpend">{money(day.spend, true)}</span>
                        </button>
                      </h3>
                      <div id={`day-${day.key}`} hidden={!open}>
                        {open && <div className="usageTableWrap">
                          <table className="usageTable dayTable">
                            <thead><tr><th scope="col">File</th><th scope="col">Time</th><th scope="col">Cost</th></tr></thead>
                            <tbody>{day.entries.map((entry) => (
                              <tr key={entry.id}>
                                <td title={entry.fileName}><bdi>{entry.fileName}</bdi></td>
                                <td>{Number.isFinite(Date.parse(entry.createdAt)) ? timeFormat.format(new Date(entry.createdAt)) : "—"}</td>
                                <td>{money(entry.costUsd || 0, true)}</td>
                              </tr>
                            ))}</tbody>
                          </table>
                        </div>}
                      </div>
                    </section>
                  );
                })}
              </div>
            </>
          ) : <div className="usageEmpty">No tracked requests yet. New transcriptions will appear here.</div>}
        </div>
      </section>

      <details className="usageDetails">
        <summary>Technical details · tokens and pricing</summary>
        <p className="usageNote">Input: {number(totals.inputTokens)} tokens · Output and reasoning: {number(totals.outputTokens)} tokens · Total: {number(totals.totalTokens)}</p>
        <p className="usageNote">App cost basis: $2 / million input tokens and $12 / million output tokens.</p>
      </details>
      <p className="usageDisclaimer">Local estimates only, not the official Gemini billing balance. Other devices, apps and unrecorded requests are not included.</p>
    </>
  );
}

export default memo(UsageView);
