using System.Net;
using System.Security.Cryptography;
using System.Text;

namespace TicketService.Infrastructure;

public static class Http
{
    public const string RequestIdHeader = "X-Request-Id";

    /// <summary>
    /// The visitor's address. Traffic only arrives through Cloudflare (which sets CF-Connecting-IP and
    /// overwrites any value a client sends) or the local gateway (which strips that header and sets
    /// X-Real-IP), so these headers can be trusted here. The services are never exposed directly.
    /// </summary>
    public static string ClientIp(HttpContext ctx)
    {
        foreach (var header in new[] { "CF-Connecting-IP", "X-Real-IP" })
        {
            var value = ctx.Request.Headers[header].ToString().Trim();
            if (value.Length > 0 && IPAddress.TryParse(value, out var ip))
            {
                return ip.ToString();
            }
        }
        return ctx.Connection.RemoteIpAddress?.ToString() ?? "unknown";
    }

    public static bool ConstantTimeEquals(string a, string b)
    {
        var ab = Encoding.UTF8.GetBytes(a);
        var bb = Encoding.UTF8.GetBytes(b);
        return CryptographicOperations.FixedTimeEquals(ab, bb);
    }

    public static string Sha256Hex(ReadOnlySpan<byte> data) => Convert.ToHexStringLower(SHA256.HashData(data));

    /// <summary>RFC 7807 problem response with a stable machine-readable code.</summary>
    public static IResult Problem(int status, string code, string title, string? detail = null) =>
        Results.Problem(
            statusCode: status,
            title: title,
            detail: detail,
            type: $"https://eticketing.dev/problems/{code}",
            extensions: new Dictionary<string, object?> { ["code"] = code });
}

/// <summary>Propagates or creates X-Request-Id and puts it in every log line of the request.</summary>
public sealed class RequestIdMiddleware(RequestDelegate next, ILogger<RequestIdMiddleware> logger)
{
    public async Task InvokeAsync(HttpContext ctx)
    {
        var incoming = ctx.Request.Headers[Http.RequestIdHeader].ToString();
        var id = !string.IsNullOrWhiteSpace(incoming) && incoming.Length <= 128 && incoming.All(c => char.IsAsciiLetterOrDigit(c) || c == '-')
            ? incoming
            : Guid.CreateVersion7().ToString();
        ctx.TraceIdentifier = id;
        ctx.Response.Headers[Http.RequestIdHeader] = id;
        using (logger.BeginScope(new Dictionary<string, object> { ["RequestId"] = id }))
        {
            await next(ctx);
        }
    }
}
