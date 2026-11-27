using TicketService.Features.Orders;
using TicketService.Infrastructure;

namespace TicketService.Features.Internal;

public sealed record BeginPaymentRequest(Guid PaymentId);
public sealed record ConfirmOrderRequest(Guid PaymentId, Guid TransactionId, DateTimeOffset PaidAt);

/// <summary>
/// Endpoints for other services only. They live under /internal, which the ingress never routes,
/// and every request must carry a valid HMAC signature (see HmacAuthMiddleware).
/// </summary>
public static class InternalEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/internal/orders").WithTags("Internal (service-to-service)");

        group.MapGet("/{id:guid}", async (Guid id, OrderService orders, CancellationToken ct) =>
        {
            var order = await orders.Load(id, ct);
            return order is null ? Http.Problem(404, "order_not_found", "Order not found") : Results.Ok(OrderDto.From(order));
        }).WithSummary("Order as the payment service sees it (amount is always taken from here).");

        group.MapPost("/{id:guid}/begin-payment", async (Guid id, BeginPaymentRequest body, OrderService orders, CancellationToken ct) =>
        {
            if (body.PaymentId == Guid.Empty)
            {
                return Http.Problem(400, "invalid_request", "paymentId is required");
            }
            var outcome = await orders.BeginPayment(id, body.PaymentId, ct);
            return outcome.Ok ? Results.Ok(OrderDto.From(outcome.Value!)) : outcome.ToProblem();
        }).WithSummary("Lock the order for one payment. Idempotent for the same payment id.");

        group.MapPost("/{id:guid}/confirm", async (Guid id, ConfirmOrderRequest body, OrderService orders, CancellationToken ct) =>
        {
            if (body.PaymentId == Guid.Empty || body.TransactionId == Guid.Empty || body.PaidAt == default)
            {
                return Http.Problem(400, "invalid_request", "paymentId, transactionId and paidAt are required");
            }
            var outcome = await orders.Confirm(id, body.PaymentId, body.TransactionId, body.PaidAt.ToUniversalTime(), ct);
            return outcome.Ok ? Results.Ok(OrderDto.From(outcome.Value!)) : outcome.ToProblem();
        }).WithSummary("Mark the order paid and issue e-tickets. Idempotent for the same payment id.");
    }
}
