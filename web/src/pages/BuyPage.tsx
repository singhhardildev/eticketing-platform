import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, api } from '@/api/client';
import { ArrowIcon, CardIcon, CheckIcon, ClockIcon, QrIcon } from '@/components/Icons';
import { ErrorState, Spinner } from '@/components/ui';
import { EVENT, tierStyle } from '@/event';
import { money, newIdempotencyKey } from '@/format';

const MAX_PER_TYPE = 10;

export function BuyPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const types = useQuery({ queryKey: ['ticket-types'], queryFn: api.ticketTypes });
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  // One key per distinct basket: a double click or a retry after a timeout cannot create a second order.
  const attempt = useRef<{ basket: string; key: string } | null>(null);

  const items = Object.entries(quantities)
    .filter(([, q]) => q > 0)
    .map(([code, quantity]) => ({ code, quantity }));
  const lines = items.flatMap((item) => {
    const type = types.data?.find((t) => t.code === item.code);
    return type ? [{ ...item, name: type.name, amount: type.priceMinor * item.quantity }] : [];
  });
  const total = lines.reduce((sum, l) => sum + l.amount, 0);
  const count = lines.reduce((sum, l) => sum + l.quantity, 0);

  const createOrder = useMutation({
    mutationFn: async () => {
      const basket = JSON.stringify(items);
      if (attempt.current?.basket !== basket) attempt.current = { basket, key: newIdempotencyKey() };
      return api.createOrder(items, attempt.current.key);
    },
    onSuccess: (order) => {
      void navigate(`/checkout/${order.id}`);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'sold_out') {
        void queryClient.invalidateQueries({ queryKey: ['ticket-types'] });
      }
    },
  });

  const setQuantity = (code: string, next: number, available: number) => {
    setQuantities((q) => ({ ...q, [code]: Math.max(0, Math.min(next, MAX_PER_TYPE, available)) }));
  };

  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <p className="kicker">
            <span className="kicker-accent">LIVE IN {EVENT.city.toUpperCase()}</span>
            <span className="kicker-dot" aria-hidden="true" />
            <span>
              {EVENT.date.toUpperCase()} · {EVENT.time}
            </span>
          </p>
          <h1 className="display">{EVENT.name}</h1>
          <p className="lede">
            One night, three ways in. Pick your tier and we hold your seats for ten minutes while you pay.
          </p>
          <ul className="chips">
            <li>
              <ClockIcon size={16} />
              Seats held for 10 min
            </li>
            <li>
              <CardIcon size={16} />
              Card or QR (UPI / QRIS)
            </li>
            <li>
              <QrIcon size={16} />
              Instant e-tickets
            </li>
          </ul>
        </div>
        <div className="poster" aria-hidden="true">
          <span className="poster-sun" />
          <span className="poster-cut poster-cut-1" />
          <span className="poster-cut poster-cut-2" />
          <span className="poster-cut poster-cut-3" />
          <span className="poster-cut poster-cut-4" />
          <span className="poster-dune poster-dune-1" />
          <span className="poster-dune poster-dune-2" />
          <span className="poster-tag">ADMIT ONE · No. 0001</span>
        </div>
      </section>

      <section aria-labelledby="tiers-heading">
        <div className="section-head">
          <h2 id="tiers-heading">Choose your tier</h2>
          <span className="muted">Prices in AED, fees included · up to {MAX_PER_TYPE} per tier</span>
        </div>

        {types.isPending ? <Spinner label="Loading tickets" /> : null}
        {types.isError ? <ErrorState error={types.error} onRetry={() => void types.refetch()} /> : null}

        {types.data ? (
          <div className="tiers">
            {types.data.map((type) => {
              const qty = quantities[type.code] ?? 0;
              const style = tierStyle(type.code);
              const soldOut = type.available === 0;
              const sold = type.quota - type.available;
              return (
                <article
                  key={type.code}
                  className={`stub tier tone-${style.tone}${qty > 0 ? ' is-picked' : ''}${soldOut ? ' is-soldout' : ''}`}
                >
                  <div className="stub-band" />
                  <div className="tier-body">
                    <div className="tier-head">
                      <div>
                        <p className="tier-code">{type.code}</p>
                        <h3 className="tier-name">{type.name}</h3>
                      </div>
                      <div className="tier-price">
                        <strong>{(type.priceMinor / 100).toFixed(0)}</strong>
                        <span>{type.currency} per ticket</span>
                      </div>
                    </div>
                    <ul className="perks">
                      {style.perks.map((perk) => (
                        <li key={perk}>
                          <CheckIcon size={16} />
                          {perk}
                        </li>
                      ))}
                    </ul>
                    <div className="stock">
                      <div className="stock-row">
                        <span className={type.available <= 10 ? 'stock-low' : ''}>
                          {soldOut ? 'Sold out' : `${type.available} left`}
                        </span>
                        <span className="muted">of {type.quota}</span>
                      </div>
                      <div className="meter">
                        <span style={{ width: `${(sold / Math.max(1, type.quota)) * 100}%` }} />
                      </div>
                    </div>
                  </div>
                  <div className="perforation" aria-hidden="true" />
                  <div className="tier-foot">
                    <div className="stepper" role="group" aria-label={`${type.name} quantity`}>
                      <button
                        type="button"
                        aria-label={`Remove one ${type.name}`}
                        disabled={qty === 0}
                        onClick={() => setQuantity(type.code, qty - 1, type.available)}
                      >
                        −
                      </button>
                      <output aria-live="polite" data-testid={`qty-${type.code}`}>
                        {qty}
                      </output>
                      <button
                        type="button"
                        className="stepper-plus"
                        aria-label={`Add one ${type.name}`}
                        disabled={soldOut || qty >= Math.min(MAX_PER_TYPE, type.available)}
                        onClick={() => setQuantity(type.code, qty + 1, type.available)}
                      >
                        +
                      </button>
                    </div>
                    <div className="subtotal">
                      <span>Subtotal</span>
                      <strong>{money(type.priceMinor * qty, type.currency)}</strong>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : null}
      </section>

      <section className="order-bar" aria-label="Your order">
        <div className="order-bar-info">
          <div>
            <span className="order-bar-label">Your order</span>
            <strong>
              {lines.length ? lines.map((l) => `${l.quantity} × ${l.name}`).join(' · ') : 'No tickets yet'}
            </strong>
          </div>
          <div className="order-bar-divider" aria-hidden="true" />
          <div>
            <span className="order-bar-label">
              Total{count ? ` · ${count} ticket${count === 1 ? '' : 's'}` : ''}
            </span>
            <strong className="order-bar-total" data-testid="order-total">
              {money(total)}
            </strong>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-ink btn-lg"
          disabled={items.length === 0 || createOrder.isPending}
          onClick={() => createOrder.mutate()}
        >
          {createOrder.isPending ? 'Holding your seats…' : 'Continue to checkout'}
          <ArrowIcon size={18} />
        </button>
      </section>
      {createOrder.isError ? <ErrorState error={createOrder.error} /> : null}
    </>
  );
}
