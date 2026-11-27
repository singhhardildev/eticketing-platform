using Microsoft.EntityFrameworkCore;
using TicketService.Data;
using TicketService.Infrastructure;
using TicketService.Security;

namespace TicketService.Features.Orders;

public sealed record TicketTypeDto(string Code, string Name, long PriceMinor, string Currency, int Quota, int Available);

public static class OrderEndpoints
{
    public const string IdempotencyHeader = "Idempotency-Key";

    public static void Map(IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/tickets")
            .WithTags("Tickets")
            .AddEndpointFilter<ApiKeyFilter>()
            .RequireRateLimiting("public");

        group.MapGet("/ticket-types", ListTicketTypes)
            .WithSummary("Ticket types with price, quota and how many are still available.");

        group.MapPost("/orders", CreateOrder)
            .WithSummary("Create an order and hold its tickets for a few minutes. Requires an Idempotency-Key header.");

        group.MapGet("/orders/{id:guid}", GetOrder)
            .WithSummary("Order details, including issued e-tickets once paid.");
    }

    private static async Task<IResult> ListTicketTypes(TicketDbContext db, CancellationToken ct)
    {
        var types = await db.TicketTypes.AsNoTracking().OrderBy(t => t.Id)
            .Select(t => new TicketTypeDto(t.Code, t.Name, t.PriceMinor, t.Currency, t.Quota, t.Quota - t.Sold - t.Reserved))
            .ToListAsync(ct);
        return Results.Ok(types);
    }

    private static async Task<IResult> CreateOrder(CreateOrderRequest? body, HttpContext http, OrderService orders, CancellationToken ct)
    {
        var key = http.Request.Headers[IdempotencyHeader].ToString();
        if (!OrderRules.IsValidIdempotencyKey(key))
        {
            return Http.Problem(400, "idempotency_key_required",
                "An Idempotency-Key header (8-128 letters, digits, '-' or '_') is required");
        }
        var errors = OrderRules.Validate(body);
        if (errors.Count > 0)
        {
            return Results.ValidationProblem(errors, title: "The order is not valid");
        }

        var outcome = await orders.Create(body!, key, ct);
        if (!outcome.Ok) return outcome.ToProblem();
        var dto = OrderDto.From(outcome.Value!);
        return outcome.Status == StatusCodes.Status201Created
            ? Results.Created($"/api/tickets/orders/{dto.Id}", dto)
            : Results.Ok(dto);
    }

    private static async Task<IResult> GetOrder(Guid id, OrderService orders, CancellationToken ct)
    {
        var order = await orders.Load(id, ct);
        return order is null
            ? Http.Problem(404, "order_not_found", "Order not found")
            : Results.Ok(OrderDto.From(order));
    }
}
