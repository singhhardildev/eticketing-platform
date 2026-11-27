using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using TicketService.Data;
using TicketService.Domain;

namespace TicketService.Tests;

[Collection(ApiCollection.Name)]
public sealed class AdminAuthTests(TicketApiFixture fx) : IAsyncLifetime
{
    public async Task InitializeAsync()
    {
        await fx.ResetAsync();
        using var scope = fx.Factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<TicketDbContext>();
        var hasher = scope.ServiceProvider.GetRequiredService<IPasswordHasher<AdminUser>>();
        var admin = new AdminUser { Id = Guid.NewGuid(), Email = TicketApiFixture.AdminEmail, PasswordHash = "", CreatedAt = DateTimeOffset.UtcNow };
        admin.PasswordHash = hasher.HashPassword(admin, TicketApiFixture.AdminPassword);
        db.AdminUsers.Add(admin);
        await db.SaveChangesAsync();
    }

    public Task DisposeAsync() => Task.CompletedTask;

    private HttpClient Browser() => fx.Factory.CreateClient(new WebApplicationFactoryClientOptions
    {
        BaseAddress = new Uri("https://localhost"),
        HandleCookies = true,
    });

    [Fact]
    public async Task Admin_endpoints_require_a_session()
    {
        var res = await Browser().GetAsync("/api/tickets/admin/availability");
        Assert.Equal(HttpStatusCode.Unauthorized, res.StatusCode);
    }

    [Fact]
    public async Task Login_sets_an_httponly_session_and_csrf_protects_logout()
    {
        var browser = Browser();
        var login = await browser.PostAsJsonAsync("/api/auth/login", new { email = "ADMIN@example.test", password = TicketApiFixture.AdminPassword });
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);

        var cookies = login.Headers.GetValues("Set-Cookie").ToList();
        var session = cookies.Single(c => c.StartsWith("admin_session=", StringComparison.Ordinal));
        Assert.Contains("httponly", session, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("secure", session, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("samesite=strict", session, StringComparison.OrdinalIgnoreCase);
        var csrfCookie = cookies.Single(c => c.StartsWith("csrf_token=", StringComparison.Ordinal));
        var csrf = csrfCookie.Split(';')[0]["csrf_token=".Length..];

        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/api/auth/me")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await browser.GetAsync("/api/tickets/admin/availability")).StatusCode);

        Assert.Equal(HttpStatusCode.Forbidden, (await browser.PostAsync("/api/auth/logout", null)).StatusCode);
        var wrong = new HttpRequestMessage(HttpMethod.Post, "/api/auth/logout");
        wrong.Headers.Add("X-CSRF-Token", new string('0', 64));
        Assert.Equal(HttpStatusCode.Forbidden, (await browser.SendAsync(wrong)).StatusCode);

        var logout = new HttpRequestMessage(HttpMethod.Post, "/api/auth/logout");
        logout.Headers.Add("X-CSRF-Token", csrf);
        Assert.Equal(HttpStatusCode.NoContent, (await browser.SendAsync(logout)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await browser.GetAsync("/api/auth/me")).StatusCode);
    }

    [Fact]
    public async Task Five_wrong_passwords_lock_the_account()
    {
        var browser = Browser();
        for (var i = 0; i < 5; i++)
        {
            var bad = await browser.PostAsJsonAsync("/api/auth/login", new { email = TicketApiFixture.AdminEmail, password = "wrong-password" });
            Assert.Equal(HttpStatusCode.Unauthorized, bad.StatusCode);
        }
        var locked = await browser.PostAsJsonAsync("/api/auth/login", new { email = TicketApiFixture.AdminEmail, password = TicketApiFixture.AdminPassword });
        Assert.Equal(HttpStatusCode.Locked, locked.StatusCode);
    }

    [Fact]
    public async Task Unknown_email_gets_the_same_answer_as_a_wrong_password()
    {
        var res = await Browser().PostAsJsonAsync("/api/auth/login", new { email = "nobody@example.test", password = "whatever-password" });
        Assert.Equal(HttpStatusCode.Unauthorized, res.StatusCode);
    }
}
