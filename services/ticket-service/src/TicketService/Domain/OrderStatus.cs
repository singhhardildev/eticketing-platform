namespace TicketService.Domain;

/// <summary>
/// Order lifecycle:
/// PENDING_PAYMENT -> PAYMENT_IN_PROGRESS -> PAID
/// PENDING_PAYMENT -> EXPIRED (hold ran out before payment started)
/// </summary>
public enum OrderStatus
{
    PendingPayment,
    PaymentInProgress,
    Paid,
    Expired,
}

public static class OrderStatusNames
{
    public const string PendingPayment = "PENDING_PAYMENT";
    public const string PaymentInProgress = "PAYMENT_IN_PROGRESS";
    public const string Paid = "PAID";
    public const string Expired = "EXPIRED";

    public static string ToDb(OrderStatus status) => status switch
    {
        OrderStatus.PendingPayment => PendingPayment,
        OrderStatus.PaymentInProgress => PaymentInProgress,
        OrderStatus.Paid => Paid,
        OrderStatus.Expired => Expired,
        _ => throw new ArgumentOutOfRangeException(nameof(status), status, null),
    };

    public static OrderStatus FromDb(string value) => value switch
    {
        PendingPayment => OrderStatus.PendingPayment,
        PaymentInProgress => OrderStatus.PaymentInProgress,
        Paid => OrderStatus.Paid,
        Expired => OrderStatus.Expired,
        _ => throw new ArgumentOutOfRangeException(nameof(value), value, null),
    };
}
