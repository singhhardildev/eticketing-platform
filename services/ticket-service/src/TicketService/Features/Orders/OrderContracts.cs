using TicketService.Domain;

namespace TicketService.Features.Orders;

public sealed record CreateOrderItem(string? Code, int Quantity);
public sealed record CreateOrderRequest(IReadOnlyList<CreateOrderItem>? Items);

public sealed record OrderItemDto(string Code, string Name, int Quantity, long UnitPriceMinor, long LineTotalMinor);
public sealed record TicketDto(string Code, string TicketType, DateTimeOffset IssuedAt);

public sealed record OrderDto(
    Guid Id,
    string OrderNumber,
    string Status,
    long TotalMinor,
    string Currency,
    IReadOnlyList<OrderItemDto> Items,
    IReadOnlyList<TicketDto> Tickets,
    Guid? PaymentId,
    Guid? TransactionId,
    DateTimeOffset CreatedAt,
    DateTimeOffset ExpiresAt,
    DateTimeOffset? PaidAt)
{
    public static OrderDto From(Order o) => new(
        o.Id,
        o.OrderNumber,
        OrderStatusNames.ToDb(o.Status),
        o.TotalMinor,
        o.Currency,
        o.Items
            .OrderBy(i => i.TicketTypeId)
            .Select(i => new OrderItemDto(
                i.TicketType?.Code ?? "",
                i.TicketType?.Name ?? "",
                i.Quantity,
                i.UnitPriceMinor,
                i.LineTotalMinor))
            .ToList(),
        o.Tickets
            .OrderBy(t => t.TicketTypeId).ThenBy(t => t.Code, StringComparer.Ordinal)
            .Select(t => new TicketDto(t.Code, t.TicketType?.Code ?? "", t.IssuedAt))
            .ToList(),
        o.PaymentId,
        o.TransactionId,
        o.CreatedAt,
        o.ExpiresAt,
        o.PaidAt);
}

public static class OrderRules
{
    public const int MaxQuantityPerType = 10;

    /// <summary>Validates the request shape. Returns field errors in ValidationProblem format.</summary>
    public static Dictionary<string, string[]> Validate(CreateOrderRequest? request)
    {
        var errors = new Dictionary<string, string[]>();
        var items = request?.Items;
        if (items is null || items.Count == 0)
        {
            errors["items"] = ["Choose at least one ticket type."];
            return errors;
        }
        if (items.Count > 10)
        {
            errors["items"] = ["Too many lines."];
            return errors;
        }

        var seen = new HashSet<string>(StringComparer.Ordinal);
        for (var i = 0; i < items.Count; i++)
        {
            var item = items[i];
            var code = item.Code?.Trim().ToUpperInvariant();
            if (string.IsNullOrEmpty(code) || code.Length > 32)
            {
                errors[$"items[{i}].code"] = ["Ticket type code is required."];
            }
            else if (!seen.Add(code))
            {
                errors[$"items[{i}].code"] = ["Each ticket type may appear only once."];
            }
            if (item.Quantity is < 1 or > MaxQuantityPerType)
            {
                errors[$"items[{i}].quantity"] = [$"Quantity must be between 1 and {MaxQuantityPerType}."];
            }
        }
        return errors;
    }

    /// <summary>Canonical form of the request (sorted, normalised) used for the idempotency hash.</summary>
    public static string Canonical(CreateOrderRequest request) =>
        string.Join(';', request.Items!
            .Select(i => (Code: i.Code!.Trim().ToUpperInvariant(), i.Quantity))
            .OrderBy(i => i.Code, StringComparer.Ordinal)
            .Select(i => $"{i.Code}={i.Quantity}"));

    public static bool IsValidIdempotencyKey(string key) =>
        key.Length is >= 8 and <= 128 && key.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_');
}
