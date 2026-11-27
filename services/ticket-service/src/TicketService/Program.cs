using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.OpenApi;
using TicketService.Background;
using TicketService.Data;
using TicketService.Domain;
using TicketService.Features.Admin;
using TicketService.Features.Auth;
using TicketService.Features.Internal;
using TicketService.Features.Orders;
using TicketService.Infrastructure;
using TicketService.Security;

var builder = WebApplication.CreateBuilder(args);

builder.Logging.ClearProviders();
builder.Logging.AddJsonConsole(o =>
{
    o.IncludeScopes = true;
    o.UseUtcTimestamp = true;
    o.TimestampFormat = "yyyy-MM-ddTHH:mm:ss.fffZ ";
});

var settings = ServiceSettings.FromConfiguration(builder.Configuration);
builder.Services.AddSingleton(settings);
builder.Services.AddSingleton(TimeProvider.System);

builder.Services.AddDbContext<TicketDbContext>(o => o
    .UseNpgsql(settings.DbConnection)
    .UseSnakeCaseNamingConvention());

builder.Services.AddScoped<OrderService>();
builder.Services.AddSingleton<AdminTokens>();
builder.Services.AddSingleton<IPasswordHasher<AdminUser>, PasswordHasher<AdminUser>>();
builder.Services.AddHostedService<OrderExpiryService>();
builder.Services.AddProblemDetails();

builder.Services
    .AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(o =>
    {
        o.MapInboundClaims = false;
        o.TokenValidationParameters = new AdminTokens(settings, TimeProvider.System).ValidationParameters();
        // The session JWT travels in an httpOnly cookie, never in JavaScript.
        o.Events = new JwtBearerEvents
        {
            OnMessageReceived = ctx =>
            {
                ctx.Token = ctx.Request.Cookies[AdminTokens.SessionCookie];
                return Task.CompletedTask;
            },
            OnChallenge = async ctx =>
            {
                ctx.HandleResponse();
                await Http.Problem(401, "unauthenticated", "Sign in to the backoffice first").ExecuteAsync(ctx.HttpContext);
            },
        };
    });
builder.Services.AddAuthorizationBuilder()
    .SetDefaultPolicy(new Microsoft.AspNetCore.Authorization.AuthorizationPolicyBuilder()
        .AddAuthenticationSchemes(JwtBearerDefaults.AuthenticationScheme)
        .RequireAuthenticatedUser()
        .RequireClaim("role", "admin")
        .Build());

builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    o.OnRejected = async (ctx, ct) =>
        await Http.Problem(429, "rate_limited", "Too many requests. Slow down and retry shortly.").ExecuteAsync(ctx.HttpContext);
    o.AddPolicy("public", http => RateLimitPartition.GetFixedWindowLimiter(Http.ClientIp(http),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 120, Window = TimeSpan.FromMinutes(1) }));
    o.AddPolicy("login", http => RateLimitPartition.GetFixedWindowLimiter(Http.ClientIp(http),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 10, Window = TimeSpan.FromMinutes(1) }));
});

builder.Services.AddOpenApi(o => o.AddDocumentTransformer((doc, _, _) =>
{
    doc.Info.Title = "Ticket Service";
    doc.Info.Description = "Ticket catalogue, stock holds, orders and e-tickets. Public endpoints need the X-Api-Key header; " +
                           "/internal endpoints need an HMAC signature; backoffice endpoints need the admin session cookie.";
    doc.Components ??= new OpenApiComponents();
    doc.Components.SecuritySchemes ??= new Dictionary<string, IOpenApiSecurityScheme>();
    doc.Components.SecuritySchemes["ApiKey"] = new OpenApiSecurityScheme
    {
        Type = SecuritySchemeType.ApiKey,
        In = ParameterLocation.Header,
        Name = ApiKeyFilter.Header,
        Description = "Publishable key for the public endpoints.",
    };
    doc.Security = [new OpenApiSecurityRequirement { [new OpenApiSecuritySchemeReference("ApiKey", doc)] = [] }];
    return Task.CompletedTask;
}));

var app = builder.Build();

if (args.Length > 0 && args[0] == "migrate")
{
    await Migrate(app);
    return;
}

app.UseMiddleware<RequestIdMiddleware>();
app.UseExceptionHandler();
app.UseStatusCodePages();
app.UseWhen(ctx => ctx.Request.Path.StartsWithSegments("/internal"), b => b.UseMiddleware<HmacAuthMiddleware>());
app.UseRateLimiter();
app.UseAuthentication();
app.UseAuthorization();

app.MapOpenApi("/api/tickets/openapi/{documentName}.json");
app.UseSwaggerUI(o =>
{
    o.RoutePrefix = "api/tickets/swagger";
    o.SwaggerEndpoint("/api/tickets/openapi/v1.json", "Ticket Service v1");
    o.DocumentTitle = "Ticket Service API";
});

app.MapGet("/healthz", () => Results.Ok(new { status = "ok" })).ExcludeFromDescription();
app.MapGet("/readyz", async (TicketDbContext db, CancellationToken ct) =>
    await db.Database.CanConnectAsync(ct) ? Results.Ok(new { status = "ready" }) : Results.StatusCode(503))
    .ExcludeFromDescription();

OrderEndpoints.Map(app);
InternalEndpoints.Map(app);
AuthEndpoints.Map(app);
AdminEndpoints.Map(app);

app.Run();

// Runs migrations and seeds the backoffice admin from ADMIN_EMAIL / ADMIN_PASSWORD.
// Used by the Kubernetes init container and the compose "migrate" service, never by the web process.
static async Task Migrate(WebApplication app)
{
    using var scope = app.Services.CreateScope();
    var db = scope.ServiceProvider.GetRequiredService<TicketDbContext>();
    var log = scope.ServiceProvider.GetRequiredService<ILoggerFactory>().CreateLogger("Migrate");
    await db.Database.MigrateAsync();
    log.LogInformation("Ticket database migrated");

    var config = app.Configuration;
    var email = config["ADMIN_EMAIL"]?.Trim().ToLowerInvariant();
    var password = config["ADMIN_PASSWORD"];
    if (string.IsNullOrEmpty(email) || string.IsNullOrEmpty(password))
    {
        log.LogInformation("ADMIN_EMAIL / ADMIN_PASSWORD not set, admin seeding skipped");
        return;
    }
    if (password.Length < 12)
    {
        throw new InvalidOperationException("ADMIN_PASSWORD must be at least 12 characters");
    }

    var hasher = scope.ServiceProvider.GetRequiredService<IPasswordHasher<AdminUser>>();
    var admin = await db.AdminUsers.SingleOrDefaultAsync(a => a.Email == email);
    if (admin is null)
    {
        admin = new AdminUser { Id = Guid.CreateVersion7(), Email = email, PasswordHash = "", CreatedAt = DateTimeOffset.UtcNow };
        db.AdminUsers.Add(admin);
    }
    // The environment is the source of truth: re-running with a new password rotates it.
    if (admin.PasswordHash.Length == 0
        || hasher.VerifyHashedPassword(admin, admin.PasswordHash, password) == PasswordVerificationResult.Failed)
    {
        admin.PasswordHash = hasher.HashPassword(admin, password);
        admin.FailedAttempts = 0;
        admin.LockedUntil = null;
    }
    await db.SaveChangesAsync();
    log.LogInformation("Backoffice admin {Email} is ready", email);
}

public partial class Program;
