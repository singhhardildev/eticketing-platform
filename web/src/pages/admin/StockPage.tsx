import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { ErrorState, Spinner } from '@/components/ui';
import { tierStyle } from '@/event';
import { money } from '@/format';
import { LiveDot, PageHead } from './shared';

export function StockPage() {
  const q = useQuery({
    queryKey: ['admin', 'availability'],
    queryFn: api.admin.availability,
    refetchInterval: 5000,
  });
  return (
    <>
      <PageHead title="Ticket stock">
        <LiveDot />
      </PageHead>
      {q.isPending ? <Spinner /> : null}
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {q.data ? (
        <div className="stock-cards">
          {q.data.map((t) => (
            <section
              key={t.code}
              className={`card stock-card tone-${tierStyle(t.code).tone}`}
              aria-label={`${t.name} stock`}
            >
              <div className="stock-card-head">
                <h2>
                  <span className="swatch" />
                  {t.name}
                </h2>
                <span className="muted">{money(t.priceMinor, t.currency)}</span>
              </div>
              <div
                className="bar bar-lg"
                role="img"
                aria-label={`${t.sold} sold, ${t.reserved} held, ${t.available} available of ${t.quota}`}
              >
                <span className="bar-sold" style={{ width: `${(t.sold / Math.max(1, t.quota)) * 100}%` }} />
                <span
                  className="bar-held"
                  style={{ width: `${(t.reserved / Math.max(1, t.quota)) * 100}%` }}
                />
              </div>
              <dl className="stock-nums">
                <div>
                  <dt>Sold</dt>
                  <dd>{t.sold}</dd>
                </div>
                <div>
                  <dt>Held</dt>
                  <dd>{t.reserved}</dd>
                </div>
                <div>
                  <dt>Available</dt>
                  <dd>{t.available}</dd>
                </div>
                <div>
                  <dt>Quota</dt>
                  <dd>{t.quota}</dd>
                </div>
              </dl>
              <p className="muted small">Revenue so far {money(t.sold * t.priceMinor, t.currency)}</p>
            </section>
          ))}
        </div>
      ) : null}
    </>
  );
}
