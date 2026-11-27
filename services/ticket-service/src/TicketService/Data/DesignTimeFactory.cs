using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace TicketService.Data;

/// <summary>Lets `dotnet ef migrations add` build the model without real configuration or a database.</summary>
public sealed class DesignTimeFactory : IDesignTimeDbContextFactory<TicketDbContext>
{
    public TicketDbContext CreateDbContext(string[] args) =>
        new(new DbContextOptionsBuilder<TicketDbContext>()
            .UseNpgsql("Host=localhost;Database=tickets_design")
            .UseSnakeCaseNamingConvention()
            .Options);
}
