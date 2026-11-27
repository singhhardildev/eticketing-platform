namespace TicketService.Domain;

/// <summary>A ticket category with a fixed price and a fixed quota.</summary>
/// <remarks>
/// Stock is tracked with two counters so the invariant is easy to check in SQL:
/// <c>sold + reserved &lt;= quota</c>. "Reserved" is stock held by unpaid orders.
/// </remarks>
public sealed class TicketType
{
    public short Id { get; set; }
    public required string Code { get; set; }
    public required string Name { get; set; }
    public long PriceMinor { get; set; }
    public required string Currency { get; set; }
    public int Quota { get; set; }
    public int Reserved { get; set; }
    public int Sold { get; set; }

    public int Available => Quota - Reserved - Sold;
}

public sealed class Order
{
    public Guid Id { get; set; }
    public required string OrderNumber { get; set; }
    public OrderStatus Status { get; set; }
    public long TotalMinor { get; set; }
    public required string Currency { get; set; }

    /// <summary>Client-supplied key that makes order creation safe to retry.</summary>
    public required string IdempotencyKey { get; set; }

    /// <summary>SHA-256 of the canonical request, so a reused key with a different body is rejected.</summary>
    public required string RequestHash { get; set; }

    public Guid? PaymentId { get; set; }
    public Guid? TransactionId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset? PaidAt { get; set; }

    public List<OrderItem> Items { get; set; } = [];
    public List<Ticket> Tickets { get; set; } = [];
}

public sealed class OrderItem
{
    public Guid OrderId { get; set; }
    public short TicketTypeId { get; set; }
    public int Quantity { get; set; }

    /// <summary>Price at the time of purchase. Never re-read from the catalogue later.</summary>
    public long UnitPriceMinor { get; set; }
    public long LineTotalMinor { get; set; }

    public TicketType? TicketType { get; set; }
}

/// <summary>One issued e-ticket. Created only when the order is paid.</summary>
public sealed class Ticket
{
    public Guid Id { get; set; }
    public Guid OrderId { get; set; }
    public short TicketTypeId { get; set; }
    public required string Code { get; set; }
    public DateTimeOffset IssuedAt { get; set; }

    public TicketType? TicketType { get; set; }
}

/// <summary>Append-only history of every order status change (the order's audit trail).</summary>
public sealed class OrderEvent
{
    public long Id { get; set; }
    public Guid OrderId { get; set; }
    public OrderStatus? FromStatus { get; set; }
    public OrderStatus ToStatus { get; set; }
    public DateTimeOffset At { get; set; }
    public required string Actor { get; set; }
    public string? Note { get; set; }
}

public sealed class AdminUser
{
    public Guid Id { get; set; }
    public required string Email { get; set; }
    public required string PasswordHash { get; set; }
    public int FailedAttempts { get; set; }
    public DateTimeOffset? LockedUntil { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}
