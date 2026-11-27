using System.Security.Cryptography;

namespace TicketService.Domain;

/// <summary>Human-friendly identifiers, generated with a CSPRNG.</summary>
public static class Codes
{
    // Crockford base32: no I, L, O or U, so codes are easy to read aloud and type.
    private const string Alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

    public static string Random(int length)
    {
        Span<char> chars = stackalloc char[length];
        for (var i = 0; i < length; i++)
        {
            chars[i] = Alphabet[RandomNumberGenerator.GetInt32(Alphabet.Length)];
        }
        return new string(chars);
    }

    /// <summary>e.g. ET-20261127-7K3F9Q</summary>
    public static string OrderNumber(DateTimeOffset now) => $"ET-{now:yyyyMMdd}-{Random(6)}";

    /// <summary>e.g. VIP-7K3F-9QXM</summary>
    public static string TicketCode(string ticketTypeCode) => $"{ticketTypeCode}-{Random(4)}-{Random(4)}";
}
