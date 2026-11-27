using System.Security.Claims;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.JsonWebTokens;
using TicketService.Data;
using TicketService.Domain;
using TicketService.Infrastructure;
using TicketService.Security;

namespace TicketService.Features.Auth;

public sealed record LoginRequest(string? Email, string? Password);
public sealed record AdminProfile(string Email);

public static class AuthEndpoints
{
    public const int MaxFailedAttempts = 5;
    public static readonly TimeSpan LockoutDuration = TimeSpan.FromMinutes(15);

    // Used when the email is unknown, so a miss costs the same as a wrong password (no user enumeration by timing).
    private static readonly string DummyHash = new PasswordHasher<AdminUser>().HashPassword(
        new AdminUser { Email = "nobody", PasswordHash = "" }, Guid.NewGuid().ToString());

    public static void Map(IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/auth").WithTags("Backoffice auth");

        group.MapPost("/login", Login)
            .RequireRateLimiting("login")
            .WithSummary("Sign in to the backoffice. Sets an httpOnly session cookie and a CSRF cookie.");

        group.MapPost("/logout", Logout)
            .RequireAuthorization()
            .AddEndpointFilter<CsrfFilter>()
            .WithSummary("Sign out. Requires the X-CSRF-Token header.");

        group.MapGet("/me", Me)
            .RequireAuthorization()
            .WithSummary("The signed-in admin.");
    }

    internal static async Task<IResult> Login(
        LoginRequest body,
        TicketDbContext db,
        AdminTokens tokens,
        IPasswordHasher<AdminUser> hasher,
        TimeProvider clock,
        HttpContext http,
        ILoggerFactory loggers,
        CancellationToken ct)
    {
        var log = loggers.CreateLogger("Auth");
        var email = body.Email?.Trim().ToLowerInvariant() ?? "";
        var password = body.Password ?? "";
        if (email.Length is 0 or > 254 || password.Length is 0 or > 256)
        {
            return Http.Problem(StatusCodes.Status400BadRequest, "invalid_request", "Email and password are required");
        }

        var now = clock.GetUtcNow();
        var user = await db.AdminUsers.SingleOrDefaultAsync(u => u.Email == email, ct);
        if (user is null)
        {
            hasher.VerifyHashedPassword(new AdminUser { Email = email, PasswordHash = DummyHash }, DummyHash, password);
            log.LogWarning("Failed admin login for unknown email from {Ip}", Http.ClientIp(http));
            return InvalidCredentials();
        }

        if (user.LockedUntil is { } until && until > now)
        {
            log.LogWarning("Login attempt on locked admin {AdminId} from {Ip}", user.Id, Http.ClientIp(http));
            return Http.Problem(StatusCodes.Status423Locked, "account_locked", "Too many failed attempts. Try again later.");
        }

        var result = hasher.VerifyHashedPassword(user, user.PasswordHash, password);
        if (result == PasswordVerificationResult.Failed)
        {
            user.FailedAttempts += 1;
            if (user.FailedAttempts >= MaxFailedAttempts)
            {
                user.LockedUntil = now.Add(LockoutDuration);
                user.FailedAttempts = 0;
            }
            await db.SaveChangesAsync(ct);
            log.LogWarning("Failed admin login for {AdminId} from {Ip}", user.Id, Http.ClientIp(http));
            return InvalidCredentials();
        }

        if (result == PasswordVerificationResult.SuccessRehashNeeded)
        {
            user.PasswordHash = hasher.HashPassword(user, password);
        }
        user.FailedAttempts = 0;
        user.LockedUntil = null;
        await db.SaveChangesAsync(ct);

        var (jwt, csrf, expires) = tokens.Issue(user.Id, user.Email);
        AdminTokens.WriteCookies(http.Response, jwt, csrf, expires);
        log.LogInformation("Admin {AdminId} signed in from {Ip}", user.Id, Http.ClientIp(http));
        return Results.Ok(new AdminProfile(user.Email));
    }

    private static IResult Logout(HttpContext http)
    {
        AdminTokens.ClearCookies(http.Response);
        return Results.NoContent();
    }

    private static IResult Me(ClaimsPrincipal user) =>
        Results.Ok(new AdminProfile(user.FindFirst(JwtRegisteredClaimNames.Email)?.Value ?? user.Identity?.Name ?? ""));

    private static IResult InvalidCredentials() =>
        Http.Problem(StatusCodes.Status401Unauthorized, "invalid_credentials", "Email or password is incorrect");
}
