using System.Security.Cryptography;
using System.Text;

namespace TicketService.Infrastructure;

/// <summary>
/// All configuration comes from environment variables and is validated at startup,
/// so a missing or malformed secret stops the process instead of failing a request later.
/// </summary>
public sealed class ServiceSettings
{
    public required string DbConnection { get; init; }
    public required IReadOnlyList<string> PublicApiKeys { get; init; }

    /// <summary>Internal callers: client id -> shared secret used for HMAC request signing.</summary>
    public required IReadOnlyDictionary<string, string> InternalClients { get; init; }

    public required ECDsa AdminJwtKey { get; init; }
    public TimeSpan OrderHold { get; init; } = TimeSpan.FromMinutes(10);
    public TimeSpan ExpirySweepInterval { get; init; } = TimeSpan.FromSeconds(30);
    public TimeSpan AdminSessionLifetime { get; init; } = TimeSpan.FromHours(8);

    public const string JwtIssuer = "eticketing-ticket-service";
    public const string JwtAudience = "eticketing-admin";

    public static ServiceSettings FromConfiguration(IConfiguration config)
    {
        var errors = new List<string>();

        string Required(string key)
        {
            var value = config[key];
            if (string.IsNullOrWhiteSpace(value))
            {
                errors.Add($"{key} is required");
                return string.Empty;
            }
            return value.Trim();
        }

        var db = Required("TICKETS_DB_CONNECTION");

        var keys = Required("PUBLIC_API_KEYS")
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .ToList();
        if (keys.Any(k => k.Length < 16))
        {
            errors.Add("PUBLIC_API_KEYS entries must be at least 16 characters");
        }

        var clients = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var pair in Required("INTERNAL_CLIENTS").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var idx = pair.IndexOf(':');
            if (idx <= 0 || idx == pair.Length - 1)
            {
                errors.Add("INTERNAL_CLIENTS must look like 'client-id:secret,other-id:secret'");
                continue;
            }
            var secret = pair[(idx + 1)..];
            if (secret.Length < 32)
            {
                errors.Add($"INTERNAL_CLIENTS secret for '{pair[..idx]}' must be at least 32 characters");
            }
            clients[pair[..idx]] = secret;
        }

        ECDsa? jwtKey = null;
        var pemB64 = Required("ADMIN_JWT_PRIVATE_KEY");
        if (pemB64.Length > 0)
        {
            try
            {
                var pem = Encoding.UTF8.GetString(Convert.FromBase64String(pemB64));
                jwtKey = ECDsa.Create();
                jwtKey.ImportFromPem(pem);
                if (jwtKey.KeySize != 256)
                {
                    errors.Add("ADMIN_JWT_PRIVATE_KEY must be a P-256 (ES256) key");
                }
            }
            catch (Exception ex) when (ex is FormatException or CryptographicException or ArgumentException)
            {
                errors.Add("ADMIN_JWT_PRIVATE_KEY must be a base64-encoded PEM EC private key");
            }
        }

        var holdMinutes = config.GetValue("ORDER_HOLD_MINUTES", 10);
        var sweepSeconds = config.GetValue("EXPIRY_SWEEP_SECONDS", 30);
        if (holdMinutes is < 1 or > 60) errors.Add("ORDER_HOLD_MINUTES must be between 1 and 60");
        if (sweepSeconds is < 1 or > 600) errors.Add("EXPIRY_SWEEP_SECONDS must be between 1 and 600");

        if (errors.Count > 0 || jwtKey is null)
        {
            throw new InvalidOperationException("Invalid configuration: " + string.Join("; ", errors));
        }

        return new ServiceSettings
        {
            DbConnection = db,
            PublicApiKeys = keys,
            InternalClients = clients,
            AdminJwtKey = jwtKey,
            OrderHold = TimeSpan.FromMinutes(holdMinutes),
            ExpirySweepInterval = TimeSpan.FromSeconds(sweepSeconds),
        };
    }
}
