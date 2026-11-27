import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/api/client';
import type { JournalEntry } from '@/api/types';
import { ArrowIcon, CheckIcon, DownloadIcon, KeyIcon, ShieldIcon } from '@/components/Icons';
import { Empty, ErrorState, Pagination, Spinner } from '@/components/ui';
import { dateTime, money } from '@/format';
import { PageHead } from './shared';

const LIVE = 5000;

function amountOf(e: JournalEntry): number {
  return e.lines.filter((l) => l.side === 'DEBIT').reduce((s, l) => s + l.amountMinor, 0);
}

function methodOf(e: JournalEntry): string {
  return (
    e.lines
      .find((l) => l.side === 'DEBIT')
      ?.accountName.split(' - ')
      .pop()
      ?.toUpperCase() ?? ''
  );
}

function short(hash: string, head = 10, tail = 4): string {
  return hash.length > head + tail ? `${hash.slice(0, head)}…${hash.slice(-tail)}` : hash;
}

export function LedgerPage() {
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const trial = useQuery({
    queryKey: ['admin', 'trial'],
    queryFn: api.admin.trialBalance,
    refetchInterval: LIVE,
  });
  // The chain is verified when the page opens and again on demand.
  const verify = useQuery({ queryKey: ['admin', 'verify'], queryFn: api.admin.verify });
  const latest = useQuery({
    queryKey: ['admin', 'entries', 1],
    queryFn: () => api.admin.entries(1),
    refetchInterval: LIVE,
  });
  const entries = useQuery({
    queryKey: ['admin', 'entries', page],
    queryFn: () => api.admin.entries(page),
    placeholderData: keepPreviousData,
    refetchInterval: LIVE,
  });

  const chain = [...(latest.data?.items ?? [])].slice(0, 6).reverse();
  const selected =
    entries.data?.items.find((e) => e.id === selectedId) ??
    latest.data?.items.find((e) => e.id === selectedId) ??
    latest.data?.items[0] ??
    null;

  return (
    <>
      <PageHead kicker="DOUBLE ENTRY · APPEND-ONLY · HASH-CHAINED · SIGNED" title="Ledger">
        <a className="btn btn-ghost" href="/api/ledger/public-key">
          <KeyIcon size={16} />
          Public key
        </a>
        <a className="btn btn-ghost" href="/api/ledger/admin/export" download="ledger-export.json">
          <DownloadIcon size={16} />
          Signed export
        </a>
        <button
          type="button"
          className="btn btn-ink"
          onClick={() => void verify.refetch()}
          disabled={verify.isFetching}
        >
          <ShieldIcon size={16} />
          {verify.isFetching ? 'Verifying…' : 'Verify chain'}
        </button>
      </PageHead>

      <div className="kpis kpis-3">
        <div className="kpi">
          <span className="kpi-label">TOTAL DEBITS</span>
          <strong>{trial.data ? money(trial.data.totalDebitsMinor) : '—'}</strong>
        </div>
        <div className="kpi">
          <span className="kpi-label">TOTAL CREDITS</span>
          <strong>{trial.data ? money(trial.data.totalCreditsMinor) : '—'}</strong>
          <span className={`kpi-sub ${trial.data?.balanced ? 'ok' : 'bad'}`} data-testid="trial-balanced">
            {trial.data ? (trial.data.balanced ? 'Balanced' : 'NOT balanced') : ' '}
          </span>
        </div>
        <div
          className={`kpi ${verify.data ? (verify.data.valid ? 'kpi-ok' : 'kpi-bad') : ''}`}
          role="status"
          aria-live="polite"
        >
          <span className="kpi-label">
            {verify.data?.valid === false ? 'CHAIN BROKEN' : 'CHAIN VERIFIED'}
          </span>
          <strong className="kpi-text" data-testid="chain-status">
            {verify.isPending
              ? 'Checking…'
              : verify.data
                ? verify.data.valid
                  ? `Intact and signed (${verify.data.entriesChecked} entries)`
                  : `Broken at #${verify.data.brokenAtSeq ?? '?'}`
                : 'Not checked'}
          </strong>
          <span className="kpi-sub">
            {verify.data
              ? verify.data.valid
                ? `Every hash links up and every Ed25519 signature checks out · key ${verify.data.keyId}`
                : verify.data.reason
              : ' '}
          </span>
        </div>
      </div>
      {verify.isError ? <ErrorState error={verify.error} /> : null}

      <section className="card" aria-labelledby="chain-heading">
        <div className="card-bar card-bar-plain">
          <h2 id="chain-heading">Hash chain</h2>
          <span className="muted small">
            Each entry seals the one before it. Change any line and every later hash breaks.
          </span>
        </div>
        {chain.length === 0 ? <Empty>No entries yet.</Empty> : null}
        <div className="chain">
          {chain.map((e, i) => (
            <div key={e.id} className="chain-link">
              <button
                type="button"
                className={`block${selected?.id === e.id ? ' is-on' : ''}`}
                onClick={() => setSelectedId(e.id)}
                aria-pressed={selected?.id === e.id}
              >
                <span className="block-top">
                  <span className="mono">#{e.seq}</span>
                  <span className={`method-tag ${methodOf(e) === 'QR' ? 'method-qr' : 'method-card'}`}>
                    {methodOf(e)}
                  </span>
                </span>
                <strong>{money(amountOf(e), e.currency)}</strong>
                <code>{e.hash.slice(0, 10)}…</code>
              </button>
              {i < chain.length - 1 ? <ArrowIcon size={20} className="chain-arrow" /> : null}
            </div>
          ))}
        </div>
      </section>

      <div className="split">
        {selected ? <EntryDetail entry={selected} /> : null}
        <section className="card card-flush balances" aria-labelledby="balances-heading">
          <div className="card-bar">
            <h2 id="balances-heading">Account balances</h2>
          </div>
          {trial.isError ? <ErrorState error={trial.error} /> : null}
          {trial.data ? (
            <table>
              <tbody>
                {trial.data.accounts.map((a) => (
                  <tr key={a.code}>
                    <td>
                      <code className="acct">{a.code}</code> {a.name}
                      <div className="muted small">
                        {a.type.toLowerCase()} · {a.normalSide.toLowerCase()} balance
                      </div>
                    </td>
                    <td className="num strong">{money(a.balanceMinor)}</td>
                  </tr>
                ))}
                <tr className="total-row">
                  <td>Debits = credits</td>
                  <td className={`num ${trial.data.balanced ? 'ok' : 'bad'}`}>
                    {money(trial.data.totalDebitsMinor)}
                  </td>
                </tr>
              </tbody>
            </table>
          ) : null}
        </section>
      </div>

      <section className="card card-flush" aria-labelledby="entries-heading">
        <div className="card-bar">
          <h2 id="entries-heading">All journal entries</h2>
        </div>
        {entries.isPending ? <Spinner /> : null}
        {entries.isError ? <ErrorState error={entries.error} /> : null}
        {entries.data && entries.data.items.length > 0 ? (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Posted</th>
                    <th>Description</th>
                    <th className="num">Amount</th>
                    <th>Hash</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.data.items.map((e) => (
                    <tr
                      key={e.id}
                      className={`row-click${selected?.id === e.id ? ' is-on' : ''}`}
                      onClick={() => setSelectedId(e.id)}
                    >
                      <td className="mono">{e.seq}</td>
                      <td className="nowrap">{dateTime(e.postedAt)}</td>
                      <td>
                        <button type="button" className="link-btn" onClick={() => setSelectedId(e.id)}>
                          {e.description}
                        </button>
                      </td>
                      <td className="num strong">{money(amountOf(e), e.currency)}</td>
                      <td className="mono" title={e.hash}>
                        {short(e.hash)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card-foot">
              <Pagination
                page={entries.data.page}
                pageSize={entries.data.pageSize}
                total={entries.data.total}
                onPage={setPage}
              />
            </div>
          </>
        ) : null}
      </section>
    </>
  );
}

function EntryDetail({ entry }: { entry: JournalEntry }) {
  const debits = entry.lines.filter((l) => l.side === 'DEBIT');
  const credits = entry.lines.filter((l) => l.side === 'CREDIT');
  const total = amountOf(entry);
  return (
    <section className="card card-flush entry" aria-label={`Journal entry ${entry.seq}`}>
      <div className="card-bar">
        <div>
          <h2>
            Entry #{entry.seq} · {entry.orderNumber}
          </h2>
          <span className="muted small">
            {entry.paymentReference} · posted {dateTime(entry.postedAt)}
          </span>
        </div>
        <span className="badge badge-succeeded">
          <CheckIcon size={12} /> balanced
        </span>
      </div>
      <div className="t-account">
        <div className="t-side">
          <span className="t-label">DEBIT</span>
          {debits.map((l) => (
            <div key={l.lineNo} className="t-line">
              <span>
                <code className="acct">{l.accountCode}</code> {l.accountName}
              </span>
              <strong className="num">{(l.amountMinor / 100).toFixed(2)}</strong>
            </div>
          ))}
        </div>
        <div className="t-side">
          <span className="t-label">CREDIT</span>
          {credits.map((l) => (
            <div key={l.lineNo} className="t-line">
              <span>
                <code className="acct">{l.accountCode}</code> {l.accountName}
              </span>
              <strong className="num">{(l.amountMinor / 100).toFixed(2)}</strong>
            </div>
          ))}
        </div>
        <div className="t-total">
          <span>Total</span>
          <strong className="num">{money(total, entry.currency)}</strong>
        </div>
        <div className="t-total">
          <span>Total</span>
          <strong className="num">{money(total, entry.currency)}</strong>
        </div>
      </div>
      <dl className="meta">
        <dt>Transaction ID</dt>
        <dd className="mono">{entry.transactionId}</dd>
        <dt>Previous hash</dt>
        <dd className="mono" title={entry.prevHash}>
          {short(entry.prevHash, 16, 6)}
        </dd>
        <dt>Hash</dt>
        <dd className="mono" title={entry.hash}>
          {short(entry.hash, 16, 6)}
        </dd>
        <dt>Signature</dt>
        <dd className="mono" title={entry.signature ?? ''}>
          {entry.signature
            ? `Ed25519 · ${short(entry.signature, 10, 6)} · key ${entry.keyId ?? ''}`
            : 'not signed yet'}
        </dd>
      </dl>
    </section>
  );
}
