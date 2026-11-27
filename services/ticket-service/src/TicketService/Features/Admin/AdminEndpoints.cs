using Microsoft.EntityFrameworkCore;
using TicketService.Data;
using TicketService.Domain;
using TicketService.Features.Orders;
using TicketService.Infrastructure;

namespace TicketService.Features.Admin;

public sealed record PagedResult<T>(IReadOnlyList<T> Items, int Page, int PageSize, int Total);
public sealed record AvailabilityDto(string Code, string Name, long PriceMinor, string Currency, int Quota, int Reserved, int Sold, int Available);
public sealed record OrderEventDto(string? FromStatus, string ToStatus, DateTimeOffset At, string Actor, string? Note);

public static class AdminEndpoints
{
    public static void Map(IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/tickets/admin").WithTags("Backoffice").RequireAuthorization();

        group.MapGet("/availability", async (TicketDbContext db, CancellationToken ct) =>
            Results.Ok(await db.TicketTypes.AsNoTracking().OrderBy(t => t.Id)
                .Select(t => new AvailabilityDto(t.Code, t.Name, t.PriceMinor, t.Currency, t.Quota, t.Reserved, t.Sold, t.Quota - t.Reserved - t.Sold))
                .ToListAsync(ct)))
            .WithSummary("Stock per ticket type: quota, held by unpaid orders, sold and available.");

        group.MapGet("/orders", async (TicketDbContext db, int? page, int? pageSize, string? status, CancellationToken ct) =>
        {
            var (p, size) = Paging(page, pageSize);
            var query = db.Orders.AsNoTracking();
            if (!string.IsNullOrWhiteSpace(status))
            {
                OrderStatus parsed;
                try
                {
                    parsed = OrderStatusNames.FromDb(status.Trim().ToUpperInvariant());
                }
                catch (ArgumentOutOfRangeException)
                {
                    return Http.Problem(400, "invalid_status", "Unknown order status");
                }
                query = query.Where(o => o.Status == parsed);
            }
            var total = await query.CountAsync(ct);
            var items = await query
                .OrderByDescending(o => o.CreatedAt)
                .Skip((p - 1) * size).Take(size)
                .Include(o => o.Items).ThenInclude(i => i.TicketType)
                .Include(o => o.Tickets).ThenInclude(t => t.TicketType)
                .AsSplitQuery()
                .ToListAsync(ct);
            return Results.Ok(new PagedResult<OrderDto>(items.Select(OrderDto.From).ToList(), p, size, total));
        }).WithSummary("Orders, newest first. Optional status filter.");

        group.MapGet("/orders/{id:guid}/events", async (Guid id, TicketDbContext db, CancellationToken ct) =>
            Results.Ok(await db.OrderEvents.AsNoTracking().Where(e => e.OrderId == id).OrderBy(e => e.Id)
                .Select(e => new OrderEventDto(
                    e.FromStatus == null ? null : OrderStatusNames.ToDb(e.FromStatus.Value),
                    OrderStatusNames.ToDb(e.ToStatus), e.At, e.Actor, e.Note))
                .ToListAsync(ct)))
            .WithSummary("Audit trail of one order's status changes.");
    }

    public static (int Page, int PageSize) Paging(int? page, int? pageSize) =>
        (Math.Max(1, page ?? 1), Math.Clamp(pageSize ?? 20, 1, 100));
}
