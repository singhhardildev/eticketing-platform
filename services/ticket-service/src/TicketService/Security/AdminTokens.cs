using System.Security.Claims;
using System.Security.Cryptography;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using TicketService.Infrastructure;

namespace TicketService.Security;

/// <summary>
/// Issues the backoffice session: an ES256-signed JWT in an httpOnly cookie, plus a readable
/// CSRF cookie. The CSRF value is also a claim inside the JWT, so the header the SPA sends back
/// is checked against the signed session, not against another cookie.
/// The payment and ledger services verify the same JWT with the public key only.
/// </summary>
public sealed class AdminTokens(ServiceSettings settings, TimeProvider clock)
{
    public const string SessionCookie = "admin_session";
    public const string CsrfCookie = "csrf_token";
    public const string CsrfHeader = "X-CSRF-Token";
    public const string CsrfClaim = "csrf";
    public const string CookiePath = "/api";

    public ECDsaSecurityKey SigningKey { get; } = new(settings.AdminJwtKey);

    public (string Jwt, string Csrf, DateTimeOffset Expires) Issue(Guid adminId, string email)
    {
        var now = clock.GetUtcNow();
        var expires = now.Add(settings.AdminSessionLifetime);
        var csrf = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
        var descriptor = new SecurityTokenDescriptor
        {
            Issuer = ServiceSettings.JwtIssuer,
            Audience = ServiceSettings.JwtAudience,
            IssuedAt = now.UtcDateTime,
            NotBefore = now.UtcDateTime,
            Expires = expires.UtcDateTime,
            Subject = new ClaimsIdentity(
            [
                new Claim(JwtRegisteredClaimNames.Sub, adminId.ToString()),
                new Claim(JwtRegisteredClaimNames.Email, email),
                new Claim(JwtRegisteredClaimNames.Jti, Guid.CreateVersion7().ToString()),
                new Claim("role", "admin"),
                new Claim(CsrfClaim, csrf),
            ]),
            SigningCredentials = new SigningCredentials(SigningKey, SecurityAlgorithms.EcdsaSha256),
        };
        var jwt = new JsonWebTokenHandler().CreateToken(descriptor);
        return (jwt, csrf, expires);
    }

    public TokenValidationParameters ValidationParameters() => new()
    {
        ValidIssuer = ServiceSettings.JwtIssuer,
        ValidAudience = ServiceSettings.JwtAudience,
        IssuerSigningKey = SigningKey,
        ValidAlgorithms = [SecurityAlgorithms.EcdsaSha256],
        ClockSkew = TimeSpan.FromSeconds(30),
        NameClaimType = JwtRegisteredClaimNames.Email,
        RoleClaimType = "role",
    };

    public static void WriteCookies(HttpResponse response, string jwt, string csrf, DateTimeOffset expires)
    {
        // Secure is always on: browsers accept Secure cookies on http://localhost, so local runs still work.
        response.Cookies.Append(SessionCookie, jwt, new CookieOptions
        {
            HttpOnly = true,
            Secure = true,
            SameSite = SameSiteMode.Strict,
            Path = CookiePath,
            Expires = expires,
        });
        response.Cookies.Append(CsrfCookie, csrf, new CookieOptions
        {
            HttpOnly = false,
            Secure = true,
            SameSite = SameSiteMode.Strict,
            Path = "/",
            Expires = expires,
        });
    }

    public static void ClearCookies(HttpResponse response)
    {
        response.Cookies.Delete(SessionCookie, new CookieOptions { Path = CookiePath, Secure = true, SameSite = SameSiteMode.Strict, HttpOnly = true });
        response.Cookies.Delete(CsrfCookie, new CookieOptions { Path = "/", Secure = true, SameSite = SameSiteMode.Strict });
    }
}

/// <summary>Mutating admin endpoints must echo the session's CSRF value in X-CSRF-Token.</summary>
public sealed class CsrfFilter : IEndpointFilter
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var http = context.HttpContext;
        var expected = http.User.FindFirst(AdminTokens.CsrfClaim)?.Value;
        var provided = http.Request.Headers[AdminTokens.CsrfHeader].ToString();
        if (string.IsNullOrEmpty(expected) || provided.Length == 0 || !Http.ConstantTimeEquals(provided, expected))
        {
            return Http.Problem(StatusCodes.Status403Forbidden, "csrf_failed", "CSRF token missing or invalid");
        }
        return await next(context);
    }
}
