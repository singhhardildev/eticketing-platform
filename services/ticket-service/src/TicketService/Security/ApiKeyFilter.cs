using TicketService.Infrastructure;

namespace TicketService.Security;

/// <summary>
/// Public endpoints require a publishable API key (X-Api-Key). It identifies the calling app;
/// it is not a secret, because it ships inside the browser bundle. Pricing, validation,
/// idempotency and rate limits are what actually protect these endpoints.
/// </summary>
public sealed class ApiKeyFilter(ServiceSettings settings) : IEndpointFilter
{
    public const string Header = "X-Api-Key";

    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var provided = context.HttpContext.Request.Headers[Header].ToString();
        var ok = false;
        foreach (var key in settings.PublicApiKeys)
        {
            // Check every key without short-circuiting, so timing does not reveal a prefix match.
            ok |= provided.Length > 0 && Http.ConstantTimeEquals(provided, key);
        }
        if (!ok)
        {
            return Http.Problem(StatusCodes.Status401Unauthorized, "invalid_api_key", "Missing or invalid API key");
        }
        return await next(context);
    }
}
