using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Testcontainers.PostgreSql;
using TicketService.Data;

namespace TicketService.Tests;

/// <summary>One real Postgres for the whole test run; the database is reset before each test.</summary>
public sealed class TicketApiFixture : IAsyncLifetime
{
    public const string ApiKey = "pk_test_0123456789abcdef";
    public const string InternalClientId = "payment-service";
    public const string InternalSecret = "test-internal-secret-0123456789abcdef0123";
    public const string AdminEmail = "admin@example.test";
    public const string AdminPassword = "correct-horse-battery";

    private readonly PostgreSqlContainer _pg = new PostgreSqlBuilder("postgres:18-alpine")
        .WithDatabase("tickets")
        .Build();

    public WebApplicationFactory<Program> Factory { get; private set; } = null!;

    public async Task InitializeAsync()
    {
        await _pg.StartAsync();
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var pem = key.ExportPkcs8PrivateKeyPem();

        Environment.SetEnvironmentVariable("TICKETS_DB_CONNECTION", _pg.GetConnectionString());
        Environment.SetEnvironmentVariable("PUBLIC_API_KEYS", ApiKey);
        Environment.SetEnvironmentVariable("INTERNAL_CLIENTS", $"{InternalClientId}:{InternalSecret}");
        Environment.SetEnvironmentVariable("ADMIN_JWT_PRIVATE_KEY", Convert.ToBase64String(Encoding.UTF8.GetBytes(pem)));
        // Keep the background sweep out of the way; tests call ExpireDue directly.
        Environment.SetEnvironmentVariable("EXPIRY_SWEEP_SECONDS", "600");

        Factory = new WebApplicationFactory<Program>();
        using var scope = Factory.Services.CreateScope();
        await scope.ServiceProvider.GetRequiredService<TicketDbContext>().Database.MigrateAsync();
    }

    public async Task DisposeAsync()
    {
        await Factory.DisposeAsync();
        await _pg.DisposeAsync();
    }

    public async Task ResetAsync()
    {
        using var scope = Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<TicketDbContext>();
        await db.Database.ExecuteSqlRawAsync(
            "TRUNCATE order_events, tickets, order_items, orders, admin_users RESTART IDENTITY; UPDATE ticket_types SET reserved = 0, sold = 0;");
    }

    public HttpClient PublicClient()
    {
        var client = Factory.CreateClient(new WebApplicationFactoryClientOptions { HandleCookies = false });
        client.DefaultRequestHeaders.Add("X-Api-Key", ApiKey);
        return client;
    }

    /// <summary>Builds a request signed the same way the payment service signs it.</summary>
    public static HttpRequestMessage Signed(HttpMethod method, string path, object? body, string secret = InternalSecret, long? timestamp = null)
    {
        var json = body is null ? "" : System.Text.Json.JsonSerializer.Serialize(body, new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web));
        var ts = (timestamp ?? DateTimeOffset.UtcNow.ToUnixTimeSeconds()).ToString(System.Globalization.CultureInfo.InvariantCulture);
        var bodyHash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(json)));
        var canonical = $"{method.Method}\n{path}\n{ts}\n{bodyHash}";
        var sig = Convert.ToHexStringLower(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(canonical)));
        var req = new HttpRequestMessage(method, path);
        if (body is not null) req.Content = new StringContent(json, Encoding.UTF8, "application/json");
        req.Headers.Add("X-Client-Id", InternalClientId);
        req.Headers.Add("X-Timestamp", ts);
        req.Headers.Add("X-Signature", sig);
        return req;
    }

    public static async Task<T> Read<T>(HttpResponseMessage res) =>
        (await res.Content.ReadFromJsonAsync<T>())!;
}

[CollectionDefinition(Name)]
public sealed class ApiCollection : ICollectionFixture<TicketApiFixture>
{
    public const string Name = "ticket-api";
}
