using System.Text;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using TicketService.Data;
using TicketService.Domain;
using TicketService.Infrastructure;

namespace TicketService.Features.Orders;

/// <summary>A business outcome: either a value or an error that maps to an HTTP problem.</summary>
public sealed record Outcome<T>(T? Value, int Status, string? Code, string? Title, string? Detail = null)
{
    public bool Ok => Code is null;
    public static Outcome<T> Success(T value, int status = 200) => new(value, status, null, null);
    public static Outcome<T> Fail(int status, string code, string title, string? detail = null) => new(default, status, code, title, detail);
    public IResult ToProblem() => Http.Problem(Status, Code ?? "error", Title ?? "Error", Detail);
}

public sealed class OrderService(TicketDbContext db, ServiceSettings settings, TimeProvider clock, ILogger<OrderService> logger)
{
    public async Task<Order?> Load(Guid id, CancellationToken ct) =>
        await db.Orders
            .AsNoTracking()
            .Include(o => o.Items).ThenInclude(i => i.TicketType)
            .Include(o => o.Tickets).ThenInclude(t => t.TicketType)
            .AsSplitQuery()
            .SingleOrDefaultAsync(o => o.Id == id, ct);

    /// <summary>
    /// Creates an order and reserves its stock in one transaction.
    /// Safe to retry with the same Idempotency-Key: the same request returns the same order.
    /// </summary>
    public async Task<Outcome<Order>> Create(CreateOrderRequest request, string idempotencyKey, CancellationToken ct)
    {
        var requestHash = Http.Sha256Hex(Encoding.UTF8.GetBytes(OrderRules.Canonical(request)));

        var existing = await FindByKey(idempotencyKey, requestHash, ct);
        if (existing is not null) return existing;

        var wanted = request.Items!
            .Select(i => (Code: i.Code!.Trim().ToUpperInvariant(), i.Quantity))
            .ToList();
        var codes = wanted.Select(w => w.Code).ToList();
        var types = await db.TicketTypes.AsNoTracking().Where(t => codes.Contains(t.Code)).ToListAsync(ct);
        var unknown = codes.Except(types.Select(t => t.Code)).ToList();
        if (unknown.Count > 0)
        {
            return Outcome<Order>.Fail(422, "unknown_ticket_type", "Unknown ticket type", string.Join(", ", unknown));
        }

        var now = clock.GetUtcNow();
        // Lock ticket_types rows in a fixed order (by id) everywhere, so concurrent transactions cannot deadlock.
        var lines = wanted
            .Select(w => (Type: types.Single(t => t.Code == w.Code), w.Quantity))
            .OrderBy(l => l.Type.Id)
            .ToList();

        var order = new Order
        {
            Id = Guid.CreateVersion7(),
            OrderNumber = Codes.OrderNumber(now),
            Status = OrderStatus.PendingPayment,
            Currency = "AED",
            IdempotencyKey = idempotencyKey,
            RequestHash = requestHash,
            CreatedAt = now,
            ExpiresAt = now.Add(settings.OrderHold),
            Items = lines.Select(l => new OrderItem
            {
                TicketTypeId = l.Type.Id,
                Quantity = l.Quantity,
                UnitPriceMinor = l.Type.PriceMinor,
                LineTotalMinor = checked(l.Type.PriceMinor * l.Quantity),
            }).ToList(),
        };
        order.TotalMinor = order.Items.Sum(i => i.LineTotalMinor);

        await using var tx = await db.Database.BeginTransactionAsync(ct);
        try
        {
            // Insert the order first: a concurrent request with the same key blocks on the unique index here
            // and fails cleanly before it reserves any stock.
            db.Orders.Add(order);
            db.OrderEvents.Add(new OrderEvent { OrderId = order.Id, ToStatus = OrderStatus.PendingPayment, At = now, Actor = "customer" });
            await db.SaveChangesAsync(ct);

            foreach (var (type, quantity) in lines)
            {
                // Atomic check-and-reserve. Zero rows means not enough stock; the CHECK constraint backs it up.
                var reserved = await db.TicketTypes
                    .Where(t => t.Id == type.Id && t.Sold + t.Reserved + quantity <= t.Quota)
                    .ExecuteUpdateAsync(s => s.SetProperty(t => t.Reserved, t => t.Reserved + quantity), ct);
                if (reserved == 0)
                {
                    await tx.RollbackAsync(ct);
                    db.ChangeTracker.Clear();
                    var left = await db.TicketTypes.AsNoTracking().Where(t => t.Id == type.Id)
                        .Select(t => t.Quota - t.Sold - t.Reserved).SingleAsync(ct);
                    return Outcome<Order>.Fail(409, "sold_out", $"Not enough {type.Name} tickets left",
                        $"Requested {quantity}, available {left}.");
                }
            }

            await tx.CommitAsync(ct);
        }
        catch (DbUpdateException ex) when (IsUniqueViolation(ex, "ix_orders_idempotency_key"))
        {
            await tx.RollbackAsync(ct);
            db.ChangeTracker.Clear();
            var winner = await FindByKey(idempotencyKey, requestHash, ct);
            if (winner is not null) return winner;
            throw;
        }

        logger.LogInformation("Order {OrderId} ({OrderNumber}) created, total {TotalMinor} {Currency}",
            order.Id, order.OrderNumber, order.TotalMinor, order.Currency);
        var created = await Load(order.Id, ct);
        return Outcome<Order>.Success(created!, StatusCodes.Status201Created);
    }

    private async Task<Outcome<Order>?> FindByKey(string key, string requestHash, CancellationToken ct)
    {
        var id = await db.Orders.AsNoTracking().Where(o => o.IdempotencyKey == key)
            .Select(o => new { o.Id, o.RequestHash }).SingleOrDefaultAsync(ct);
        if (id is null) return null;
        if (id.RequestHash != requestHash)
        {
            return Outcome<Order>.Fail(422, "idempotency_key_reused",
                "This Idempotency-Key was already used for a different request");
        }
        return Outcome<Order>.Success((await Load(id.Id, ct))!);
    }

    /// <summary>
    /// Called by the payment service before it charges. Moves the order out of reach of the expiry
    /// sweep, so a payment that takes a few seconds (QR) can never land on an expired order.
    /// Idempotent for the same payment id.
    /// </summary>
    public async Task<Outcome<Order>> BeginPayment(Guid orderId, Guid paymentId, CancellationToken ct)
    {
        var now = clock.GetUtcNow();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var moved = await db.Orders
            .Where(o => o.Id == orderId && o.Status == OrderStatus.PendingPayment && o.ExpiresAt > now)
            .ExecuteUpdateAsync(s => s
                .SetProperty(o => o.Status, OrderStatus.PaymentInProgress)
                .SetProperty(o => o.PaymentId, paymentId), ct);
        if (moved == 1)
        {
            db.OrderEvents.Add(new OrderEvent
            {
                OrderId = orderId,
                FromStatus = OrderStatus.PendingPayment,
                ToStatus = OrderStatus.PaymentInProgress,
                At = now,
                Actor = "payment-service",
                Note = $"payment {paymentId}",
            });
            await db.SaveChangesAsync(ct);
            await tx.CommitAsync(ct);
            return Outcome<Order>.Success((await Load(orderId, ct))!);
        }
        await tx.RollbackAsync(ct);

        var order = await Load(orderId, ct);
        if (order is null) return Outcome<Order>.Fail(404, "order_not_found", "Order not found");
        if (order.PaymentId == paymentId && order.Status is OrderStatus.PaymentInProgress or OrderStatus.Paid)
        {
            return Outcome<Order>.Success(order);
        }
        return order.Status switch
        {
            OrderStatus.PendingPayment => Outcome<Order>.Fail(409, "order_expired", "The hold on this order has expired"),
            OrderStatus.Expired => Outcome<Order>.Fail(409, "order_expired", "The hold on this order has expired"),
            OrderStatus.Paid => Outcome<Order>.Fail(409, "order_already_paid", "This order is already paid"),
            _ => Outcome<Order>.Fail(409, "payment_in_progress", "Another payment for this order is in progress"),
        };
    }

    /// <summary>
    /// Called (through the payment service's outbox) once a payment has succeeded.
    /// Converts the reservation into sold stock and issues one e-ticket per seat. Idempotent.
    /// </summary>
    public async Task<Outcome<Order>> Confirm(Guid orderId, Guid paymentId, Guid transactionId, DateTimeOffset paidAt, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // Row lock: confirm and the expiry sweep can never interleave on the same order.
        await db.Database.ExecuteSqlInterpolatedAsync($"SELECT 1 FROM orders WHERE id = {orderId} FOR UPDATE", ct);
        var order = await db.Orders.Include(o => o.Items).ThenInclude(i => i.TicketType)
            .SingleOrDefaultAsync(o => o.Id == orderId, ct);
        if (order is null)
        {
            return Outcome<Order>.Fail(404, "order_not_found", "Order not found");
        }
        if (order.Status == OrderStatus.Paid)
        {
            await tx.RollbackAsync(ct);
            return order.PaymentId == paymentId
                ? Outcome<Order>.Success((await Load(orderId, ct))!)
                : Outcome<Order>.Fail(409, "order_already_paid", "This order was paid by a different payment");
        }
        if (order.Status != OrderStatus.PaymentInProgress || order.PaymentId != paymentId)
        {
            return Outcome<Order>.Fail(409, "payment_mismatch", "This payment is not the one in progress for the order");
        }

        var now = clock.GetUtcNow();
        foreach (var item in order.Items.OrderBy(i => i.TicketTypeId))
        {
            var moved = await db.TicketTypes
                .Where(t => t.Id == item.TicketTypeId && t.Reserved >= item.Quantity)
                .ExecuteUpdateAsync(s => s
                    .SetProperty(t => t.Reserved, t => t.Reserved - item.Quantity)
                    .SetProperty(t => t.Sold, t => t.Sold + item.Quantity), ct);
            if (moved != 1)
            {
                // Should be impossible: the reservation is held while the order is PAYMENT_IN_PROGRESS.
                throw new InvalidOperationException($"Reservation missing for order {orderId}, ticket type {item.TicketTypeId}");
            }
            for (var n = 0; n < item.Quantity; n++)
            {
                db.Tickets.Add(new Ticket
                {
                    Id = Guid.CreateVersion7(),
                    OrderId = order.Id,
                    TicketTypeId = item.TicketTypeId,
                    Code = Codes.TicketCode(item.TicketType!.Code),
                    IssuedAt = now,
                });
            }
        }

        order.Status = OrderStatus.Paid;
        order.TransactionId = transactionId;
        order.PaidAt = paidAt;
        db.OrderEvents.Add(new OrderEvent
        {
            OrderId = order.Id,
            FromStatus = OrderStatus.PaymentInProgress,
            ToStatus = OrderStatus.Paid,
            At = now,
            Actor = "payment-service",
            Note = $"transaction {transactionId}",
        });
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);

        logger.LogInformation("Order {OrderId} paid by payment {PaymentId}, transaction {TransactionId}", orderId, paymentId, transactionId);
        return Outcome<Order>.Success((await Load(orderId, ct))!);
    }

    /// <summary>Expires unpaid orders whose hold ran out and returns their stock. Returns how many expired.</summary>
    public async Task<int> ExpireDue(int batchSize, CancellationToken ct)
    {
        var now = clock.GetUtcNow();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // SKIP LOCKED: several replicas can sweep at once without blocking each other or double-releasing.
        var ids = await db.Database
            .SqlQuery<Guid>($"""
                SELECT id AS "Value" FROM orders
                WHERE status = 'PENDING_PAYMENT' AND expires_at <= {now}
                ORDER BY expires_at
                LIMIT {batchSize}
                FOR UPDATE SKIP LOCKED
                """)
            .ToListAsync(ct);
        if (ids.Count == 0)
        {
            await tx.RollbackAsync(ct);
            return 0;
        }

        var releases = await db.OrderItems.Where(i => ids.Contains(i.OrderId))
            .GroupBy(i => i.TicketTypeId)
            .Select(g => new { TicketTypeId = g.Key, Quantity = g.Sum(i => i.Quantity) })
            .ToListAsync(ct);
        foreach (var release in releases.OrderBy(r => r.TicketTypeId))
        {
            await db.TicketTypes.Where(t => t.Id == release.TicketTypeId)
                .ExecuteUpdateAsync(s => s.SetProperty(t => t.Reserved, t => t.Reserved - release.Quantity), ct);
        }
        await db.Orders.Where(o => ids.Contains(o.Id))
            .ExecuteUpdateAsync(s => s.SetProperty(o => o.Status, OrderStatus.Expired), ct);
        db.OrderEvents.AddRange(ids.Select(id => new OrderEvent
        {
            OrderId = id,
            FromStatus = OrderStatus.PendingPayment,
            ToStatus = OrderStatus.Expired,
            At = now,
            Actor = "expiry-sweep",
        }));
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return ids.Count;
    }

    private static bool IsUniqueViolation(DbUpdateException ex, string constraint) =>
        ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation } pg
        && string.Equals(pg.ConstraintName, constraint, StringComparison.Ordinal);
}
