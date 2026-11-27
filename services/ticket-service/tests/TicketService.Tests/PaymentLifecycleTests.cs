using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TicketService.Data;
using TicketService.Features.Orders;

namespace TicketService.Tests;

[Collection(ApiCollection.Name)]
public sealed class PaymentLifecycleTests(TicketApiFixture fx) : IAsyncLifetime
{
    public Task InitializeAsync() => fx.ResetAsync();
    public Task DisposeAsync() => Task.CompletedTask;

    private async Task<OrderDto> NewOrder(params (string Code, int Qty)[] items)
    {
        var req = new HttpRequestMessage(HttpMethod.Post, "/api/tickets/orders")
        {
            Content = JsonContent.Create(new { items = items.Select(i => new { code = i.Code, quantity = i.Qty }) }),
        };
        req.Headers.Add("Idempotency-Key", Guid.NewGuid().ToString());
        var res = await fx.PublicClient().SendAsync(req);
        res.EnsureSuccessStatusCode();
        return await TicketApiFixture.Read<OrderDto>(res);
    }

    private async Task<HttpResponseMessage> Internal(HttpMethod method, string path, object? body = null) =>
        await fx.Factory.CreateClient().SendAsync(TicketApiFixture.Signed(method, path, body));

    [Fact]
    public async Task Internal_endpoints_reject_unsigned_tampered_and_stale_requests()
    {
        var order = await NewOrder(("GOLD", 1));
        var client = fx.Factory.CreateClient();
        var path = $"/internal/orders/{order.Id}";

        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync(path)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized,
            (await client.SendAsync(TicketApiFixture.Signed(HttpMethod.Get, path, null, secret: "wrong-secret-wrong-secret-wrong-secret"))).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized,
            (await client.SendAsync(TicketApiFixture.Signed(HttpMethod.Get, path, null, timestamp: DateTimeOffset.UtcNow.AddMinutes(-10).ToUnixTimeSeconds()))).StatusCode);

        // Signature covers the body: swapping the body after signing is rejected.
        var tampered = TicketApiFixture.Signed(HttpMethod.Post, $"{path}/begin-payment", new { paymentId = Guid.NewGuid() });
        tampered.Content = JsonContent.Create(new { paymentId = Guid.NewGuid() });
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.SendAsync(tampered)).StatusCode);

        Assert.Equal(HttpStatusCode.OK, (await client.SendAsync(TicketApiFixture.Signed(HttpMethod.Get, path, null))).StatusCode);
    }

    [Fact]
    public async Task Begin_payment_then_confirm_issues_tickets_and_moves_stock_to_sold()
    {
        var order = await NewOrder(("GOLD", 2), ("VIP", 1));
        var paymentId = Guid.NewGuid();
        var transactionId = Guid.NewGuid();

        var begin = await Internal(HttpMethod.Post, $"/internal/orders/{order.Id}/begin-payment", new { paymentId });
        Assert.Equal(HttpStatusCode.OK, begin.StatusCode);
        Assert.Equal("PAYMENT_IN_PROGRESS", (await TicketApiFixture.Read<OrderDto>(begin)).Status);

        // Idempotent for the same payment.
        Assert.Equal(HttpStatusCode.OK, (await Internal(HttpMethod.Post, $"/internal/orders/{order.Id}/begin-payment", new { paymentId })).StatusCode);
        // A second payment cannot start.
        Assert.Equal(HttpStatusCode.Conflict,
            (await Internal(HttpMethod.Post, $"/internal/orders/{order.Id}/begin-payment", new { paymentId = Guid.NewGuid() })).StatusCode);

        var confirmBody = new { paymentId, transactionId, paidAt = DateTimeOffset.UtcNow };
        var confirm = await Internal(HttpMethod.Post, $"/internal/orders/{order.Id}/confirm", confirmBody);
        Assert.Equal(HttpStatusCode.OK, confirm.StatusCode);
        var paid = await TicketApiFixture.Read<OrderDto>(confirm);
        Assert.Equal("PAID", paid.Status);
        Assert.Equal(transactionId, paid.TransactionId);
        Assert.Equal(3, paid.Tickets.Count);
        Assert.Equal(3, paid.Tickets.Select(t => t.Code).Distinct().Count());

        // Confirming again (an outbox retry) changes nothing.
        var again = await Internal(HttpMethod.Post, $"/internal/orders/{order.Id}/confirm", confirmBody);
        Assert.Equal(HttpStatusCode.OK, again.StatusCode);
        Assert.Equal(3, (await TicketApiFixture.Read<OrderDto>(again)).Tickets.Count);

        using var scope = fx.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<TicketDbContext>();
        var gold = await db.TicketTypes.AsNoTracking().SingleAsync(t => t.Code == "GOLD");
        Assert.Equal((0, 2), (gold.Reserved, gold.Sold));
        Assert.Equal(3, await db.OrderEvents.CountAsync(e => e.OrderId == order.Id));
    }

    [Fact]
    public async Task Confirm_with_a_different_payment_is_refused()
    {
        var order = await NewOrder(("PREMIUM", 1));
        var paymentId = Guid.NewGuid();
        await Internal(HttpMethod.Post, $"/internal/orders/{order.Id}/begin-payment", new { paymentId });
        var res = await Internal(HttpMethod.Post, $"/internal/orders/{order.Id}/confirm",
            new { paymentId = Guid.NewGuid(), transactionId = Guid.NewGuid(), paidAt = DateTimeOffset.UtcNow });
        Assert.Equal(HttpStatusCode.Conflict, res.StatusCode);
    }

    [Fact]
    public async Task Expired_holds_release_stock_and_cannot_be_paid()
    {
        var order = await NewOrder(("VIP", 4));
        using var scope = fx.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<TicketDbContext>();
        await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE orders SET expires_at = now() - interval '1 minute' WHERE id = {order.Id}");

        var expired = await scope.ServiceProvider.GetRequiredService<OrderService>().ExpireDue(100, CancellationToken.None);
        Assert.Equal(1, expired);

        var vip = await db.TicketTypes.AsNoTracking().SingleAsync(t => t.Code == "VIP");
        Assert.Equal(0, vip.Reserved);
        var res = await Internal(HttpMethod.Post, $"/internal/orders/{order.Id}/begin-payment", new { paymentId = Guid.NewGuid() });
        Assert.Equal(HttpStatusCode.Conflict, res.StatusCode);
    }

    [Fact]
    public async Task An_order_locked_for_payment_is_never_expired()
    {
        var order = await NewOrder(("GOLD", 1));
        await Internal(HttpMethod.Post, $"/internal/orders/{order.Id}/begin-payment", new { paymentId = Guid.NewGuid() });
        using var scope = fx.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<TicketDbContext>();
        await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE orders SET expires_at = now() - interval '1 minute' WHERE id = {order.Id}");

        Assert.Equal(0, await scope.ServiceProvider.GetRequiredService<OrderService>().ExpireDue(100, CancellationToken.None));
        Assert.Equal(1, (await db.TicketTypes.AsNoTracking().SingleAsync(t => t.Code == "GOLD")).Reserved);
    }
}
