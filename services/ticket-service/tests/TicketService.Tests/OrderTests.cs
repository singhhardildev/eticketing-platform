using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using TicketService.Data;
using TicketService.Features.Orders;

namespace TicketService.Tests;

[Collection(ApiCollection.Name)]
public sealed class OrderTests(TicketApiFixture fx) : IAsyncLifetime
{
    public Task InitializeAsync() => fx.ResetAsync();
    public Task DisposeAsync() => Task.CompletedTask;

    private static object Body(params (string Code, int Qty)[] items) =>
        new { items = items.Select(i => new { code = i.Code, quantity = i.Qty }) };

    private static async Task<HttpResponseMessage> PostOrder(HttpClient client, object body, string? key = null)
    {
        var req = new HttpRequestMessage(HttpMethod.Post, "/api/tickets/orders") { Content = JsonContent.Create(body) };
        req.Headers.Add("Idempotency-Key", key ?? Guid.NewGuid().ToString());
        return await client.SendAsync(req);
    }

    [Fact]
    public async Task Lists_the_three_ticket_types_with_full_quota()
    {
        var types = (await fx.PublicClient().GetFromJsonAsync<List<TicketTypeDto>>("/api/tickets/ticket-types"))!;
        Assert.Equal(["GOLD", "PREMIUM", "VIP"], types.Select(t => t.Code));
        Assert.Equal([10000L, 20000L, 50000L], types.Select(t => t.PriceMinor));
        Assert.All(types, t => Assert.Equal(100, t.Available));
    }

    [Fact]
    public async Task Rejects_requests_without_the_api_key()
    {
        var client = fx.Factory.CreateClient();
        var res = await client.GetAsync("/api/tickets/ticket-types");
        Assert.Equal(HttpStatusCode.Unauthorized, res.StatusCode);
    }

    [Fact]
    public async Task Creates_an_order_with_a_server_side_total_and_holds_the_stock()
    {
        var client = fx.PublicClient();
        var res = await PostOrder(client, Body(("gold", 2), ("VIP", 1)));
        Assert.Equal(HttpStatusCode.Created, res.StatusCode);
        var order = await TicketApiFixture.Read<OrderDto>(res);
        Assert.Equal(70000, order.TotalMinor);
        Assert.Equal("PENDING_PAYMENT", order.Status);
        Assert.Equal("AED", order.Currency);
        Assert.Matches("^ET-\\d{8}-[0-9A-Z]{6}$", order.OrderNumber);

        var types = (await client.GetFromJsonAsync<List<TicketTypeDto>>("/api/tickets/ticket-types"))!;
        Assert.Equal(98, types.Single(t => t.Code == "GOLD").Available);
        Assert.Equal(99, types.Single(t => t.Code == "VIP").Available);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(11)]
    [InlineData(-1)]
    public async Task Rejects_out_of_range_quantities(int qty)
    {
        var res = await PostOrder(fx.PublicClient(), Body(("GOLD", qty)));
        Assert.Equal(HttpStatusCode.BadRequest, res.StatusCode);
    }

    [Fact]
    public async Task Rejects_duplicate_lines_unknown_types_and_missing_keys()
    {
        var client = fx.PublicClient();
        Assert.Equal(HttpStatusCode.BadRequest, (await PostOrder(client, Body(("GOLD", 1), ("gold", 1)))).StatusCode);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, (await PostOrder(client, Body(("PLATINUM", 1)))).StatusCode);

        var noKey = new HttpRequestMessage(HttpMethod.Post, "/api/tickets/orders") { Content = JsonContent.Create(Body(("GOLD", 1))) };
        Assert.Equal(HttpStatusCode.BadRequest, (await client.SendAsync(noKey)).StatusCode);
    }

    [Fact]
    public async Task Same_idempotency_key_returns_the_same_order_and_does_not_hold_stock_twice()
    {
        var client = fx.PublicClient();
        var key = Guid.NewGuid().ToString();
        var first = await TicketApiFixture.Read<OrderDto>(await PostOrder(client, Body(("PREMIUM", 3)), key));
        var again = await PostOrder(client, Body(("PREMIUM", 3)), key);
        Assert.Equal(HttpStatusCode.OK, again.StatusCode);
        Assert.Equal(first.Id, (await TicketApiFixture.Read<OrderDto>(again)).Id);

        var types = await client.GetFromJsonAsync<List<TicketTypeDto>>("/api/tickets/ticket-types");
        Assert.Equal(97, types!.Single(t => t.Code == "PREMIUM").Available);

        var different = await PostOrder(client, Body(("PREMIUM", 4)), key);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, different.StatusCode);
    }

    [Fact]
    public async Task Never_oversells_under_concurrency()
    {
        // 120 buyers race for the last 100 VIP tickets, each on its own connection.
        var tasks = Enumerable.Range(0, 120).Select(async _ =>
        {
            using var scope = fx.Factory.Services.CreateScope();
            var orders = scope.ServiceProvider.GetRequiredService<OrderService>();
            var outcome = await orders.Create(
                new CreateOrderRequest([new CreateOrderItem("VIP", 1)]), Guid.NewGuid().ToString(), CancellationToken.None);
            return outcome.Ok ? "ok" : outcome.Code;
        });
        var results = await Task.WhenAll(tasks);

        Assert.Equal(100, results.Count(r => r == "ok"));
        Assert.Equal(20, results.Count(r => r == "sold_out"));

        using var check = fx.Factory.Services.CreateScope();
        var vip = await check.ServiceProvider.GetRequiredService<TicketDbContext>().TicketTypes.AsNoTracking().SingleAsync(t => t.Code == "VIP");
        Assert.Equal(100, vip.Reserved);
        Assert.Equal(0, vip.Available);
    }

    [Fact]
    public async Task Concurrent_retries_with_one_key_create_one_order()
    {
        var key = Guid.NewGuid().ToString();
        var tasks = Enumerable.Range(0, 10).Select(async _ =>
        {
            using var scope = fx.Factory.Services.CreateScope();
            var orders = scope.ServiceProvider.GetRequiredService<OrderService>();
            var outcome = await orders.Create(new CreateOrderRequest([new CreateOrderItem("GOLD", 2)]), key, CancellationToken.None);
            return outcome.Value!.Id;
        });
        var ids = await Task.WhenAll(tasks);
        Assert.Single(ids.Distinct());

        using var check = fx.Factory.Services.CreateScope();
        var gold = await check.ServiceProvider.GetRequiredService<TicketDbContext>().TicketTypes.AsNoTracking().SingleAsync(t => t.Code == "GOLD");
        Assert.Equal(2, gold.Reserved);
    }

    [Fact]
    public async Task Database_constraint_blocks_oversell_even_if_code_is_bypassed()
    {
        using var scope = fx.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<TicketDbContext>();
        var ex = await Assert.ThrowsAsync<PostgresException>(() =>
            db.Database.ExecuteSqlRawAsync("UPDATE ticket_types SET sold = quota + 1 WHERE code = 'GOLD'"));
        Assert.Equal(PostgresErrorCodes.CheckViolation, ex.SqlState);
    }

    [Fact]
    public async Task Unknown_order_is_404()
    {
        var res = await fx.PublicClient().GetAsync($"/api/tickets/orders/{Guid.NewGuid()}");
        Assert.Equal(HttpStatusCode.NotFound, res.StatusCode);
    }
}
