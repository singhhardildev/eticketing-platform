using TicketService.Features.Orders;
using TicketService.Infrastructure;

namespace TicketService.Background;

/// <summary>Periodically expires unpaid orders whose hold ran out, returning the stock to sale.</summary>
public sealed class OrderExpiryService(
    IServiceScopeFactory scopes,
    ServiceSettings settings,
    TimeProvider clock,
    ILogger<OrderExpiryService> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(settings.ExpirySweepInterval, clock);
        do
        {
            try
            {
                int expired;
                do
                {
                    using var scope = scopes.CreateScope();
                    var orders = scope.ServiceProvider.GetRequiredService<OrderService>();
                    expired = await orders.ExpireDue(100, stoppingToken);
                    if (expired > 0) logger.LogInformation("Expired {Count} unpaid orders", expired);
                } while (expired == 100 && !stoppingToken.IsCancellationRequested);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                // Keep sweeping: a transient database error must not stop expiry for good.
                logger.LogError(ex, "Order expiry sweep failed");
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false));
    }
}
