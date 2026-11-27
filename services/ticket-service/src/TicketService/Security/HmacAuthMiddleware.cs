using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using TicketService.Infrastructure;

namespace TicketService.Security;

/// <summary>
/// Service-to-service authentication with a ClientID/ClientSecret pair.
/// The caller signs METHOD, path, timestamp and a SHA-256 of the body with HMAC-SHA256.
/// The secret never travels on the wire, the body cannot be altered, and a 5-minute window
/// limits replay (the internal endpoints are idempotent, so a replay inside it changes nothing).
/// </summary>
public sealed class HmacAuthMiddleware(RequestDelegate next, ServiceSettings settings, ILogger<HmacAuthMiddleware> logger)
{
    public const string ClientIdHeader = "X-Client-Id";
    public const string TimestampHeader = "X-Timestamp";
    public const string SignatureHeader = "X-Signature";
    public const string CallerItem = "internal-caller";
    private static readonly TimeSpan MaxSkew = TimeSpan.FromMinutes(5);
    private const int MaxBodyBytes = 64 * 1024;

    public async Task InvokeAsync(HttpContext ctx)
    {
        var clientId = ctx.Request.Headers[ClientIdHeader].ToString();
        var timestamp = ctx.Request.Headers[TimestampHeader].ToString();
        var signature = ctx.Request.Headers[SignatureHeader].ToString();

        if (!settings.InternalClients.TryGetValue(clientId, out var secret)
            || !long.TryParse(timestamp, NumberStyles.None, CultureInfo.InvariantCulture, out var unix))
        {
            await Reject(ctx, "unknown client or missing signature headers");
            return;
        }

        var sent = DateTimeOffset.FromUnixTimeSeconds(unix);
        if ((DateTimeOffset.UtcNow - sent).Duration() > MaxSkew)
        {
            await Reject(ctx, "timestamp outside the allowed window");
            return;
        }

        if (ctx.Request.ContentLength > MaxBodyBytes)
        {
            await Reject(ctx, "body too large", StatusCodes.Status413PayloadTooLarge);
            return;
        }

        ctx.Request.EnableBuffering(bufferThreshold: MaxBodyBytes);
        using var ms = new MemoryStream();
        await ctx.Request.Body.CopyToAsync(ms, ctx.RequestAborted);
        if (ms.Length > MaxBodyBytes)
        {
            await Reject(ctx, "body too large", StatusCodes.Status413PayloadTooLarge);
            return;
        }
        ctx.Request.Body.Position = 0;

        var canonical = string.Join('\n',
            ctx.Request.Method.ToUpperInvariant(),
            ctx.Request.Path.Value + ctx.Request.QueryString.Value,
            timestamp,
            Http.Sha256Hex(ms.ToArray()));
        var expected = Convert.ToHexStringLower(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(canonical)));

        if (signature.Length != expected.Length || !Http.ConstantTimeEquals(signature.ToLowerInvariant(), expected))
        {
            await Reject(ctx, "bad signature");
            return;
        }

        ctx.Items[CallerItem] = clientId;
        await next(ctx);
    }

    private async Task Reject(HttpContext ctx, string reason, int status = StatusCodes.Status401Unauthorized)
    {
        logger.LogWarning("Internal request rejected: {Reason} (client {ClientId}, path {Path})",
            reason, ctx.Request.Headers[ClientIdHeader].ToString(), ctx.Request.Path.Value);
        await Http.Problem(status, "invalid_signature", "Request signature rejected").ExecuteAsync(ctx);
    }
}
