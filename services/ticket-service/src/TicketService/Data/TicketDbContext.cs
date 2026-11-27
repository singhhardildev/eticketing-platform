using Microsoft.EntityFrameworkCore;
using TicketService.Domain;

namespace TicketService.Data;

public sealed class TicketDbContext(DbContextOptions<TicketDbContext> options) : DbContext(options)
{
    public DbSet<TicketType> TicketTypes => Set<TicketType>();
    public DbSet<Order> Orders => Set<Order>();
    public DbSet<OrderItem> OrderItems => Set<OrderItem>();
    public DbSet<Ticket> Tickets => Set<Ticket>();
    public DbSet<OrderEvent> OrderEvents => Set<OrderEvent>();
    public DbSet<AdminUser> AdminUsers => Set<AdminUser>();

    protected override void OnModelCreating(ModelBuilder model)
    {
        model.Entity<TicketType>(e =>
        {
            e.ToTable("ticket_types", t =>
            {
                t.HasCheckConstraint("ck_ticket_types_price_positive", "price_minor > 0");
                t.HasCheckConstraint("ck_ticket_types_counters_non_negative", "quota >= 0 AND reserved >= 0 AND sold >= 0");
                // The no-oversell invariant, enforced by the database itself.
                t.HasCheckConstraint("ck_ticket_types_within_quota", "sold + reserved <= quota");
                t.HasCheckConstraint("ck_ticket_types_currency", "currency ~ '^[A-Z]{3}$'");
            });
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Code).HasMaxLength(32);
            e.Property(x => x.Name).HasMaxLength(64);
            e.Property(x => x.Currency).HasMaxLength(3).IsFixedLength();
            e.HasIndex(x => x.Code).IsUnique();
            e.Ignore(x => x.Available);
            e.HasData(
                new TicketType { Id = 1, Code = "GOLD", Name = "Gold", PriceMinor = 100_00, Currency = "AED", Quota = 100 },
                new TicketType { Id = 2, Code = "PREMIUM", Name = "Premium", PriceMinor = 200_00, Currency = "AED", Quota = 100 },
                new TicketType { Id = 3, Code = "VIP", Name = "VIP", PriceMinor = 500_00, Currency = "AED", Quota = 100 });
        });

        model.Entity<Order>(e =>
        {
            e.ToTable("orders", t =>
            {
                t.HasCheckConstraint("ck_orders_status",
                    "status IN ('PENDING_PAYMENT','PAYMENT_IN_PROGRESS','PAID','EXPIRED')");
                t.HasCheckConstraint("ck_orders_total_positive", "total_minor > 0");
                t.HasCheckConstraint("ck_orders_paid_has_payment",
                    "status <> 'PAID' OR (payment_id IS NOT NULL AND transaction_id IS NOT NULL AND paid_at IS NOT NULL)");
                t.HasCheckConstraint("ck_orders_in_progress_has_payment",
                    "status <> 'PAYMENT_IN_PROGRESS' OR payment_id IS NOT NULL");
            });
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.OrderNumber).HasMaxLength(32);
            e.Property(x => x.Status)
                .HasMaxLength(24)
                .HasConversion(v => OrderStatusNames.ToDb(v), v => OrderStatusNames.FromDb(v));
            e.Property(x => x.Currency).HasMaxLength(3).IsFixedLength();
            e.Property(x => x.IdempotencyKey).HasMaxLength(128);
            e.Property(x => x.RequestHash).HasMaxLength(64);
            e.HasIndex(x => x.OrderNumber).IsUnique();
            e.HasIndex(x => x.IdempotencyKey).IsUnique();
            e.HasIndex(x => x.PaymentId).IsUnique();
            // The expiry sweep scans unpaid orders by expiry time.
            e.HasIndex(x => new { x.Status, x.ExpiresAt });
            e.HasIndex(x => x.CreatedAt);
            e.HasMany(x => x.Items).WithOne().HasForeignKey(x => x.OrderId).OnDelete(DeleteBehavior.Restrict);
            e.HasMany(x => x.Tickets).WithOne().HasForeignKey(x => x.OrderId).OnDelete(DeleteBehavior.Restrict);
        });

        model.Entity<OrderItem>(e =>
        {
            e.ToTable("order_items", t =>
            {
                t.HasCheckConstraint("ck_order_items_quantity", "quantity BETWEEN 1 AND 10");
                t.HasCheckConstraint("ck_order_items_price_positive", "unit_price_minor > 0");
                t.HasCheckConstraint("ck_order_items_line_total", "line_total_minor = unit_price_minor * quantity");
            });
            e.HasKey(x => new { x.OrderId, x.TicketTypeId });
            e.HasOne(x => x.TicketType).WithMany().HasForeignKey(x => x.TicketTypeId).OnDelete(DeleteBehavior.Restrict);
        });

        model.Entity<Ticket>(e =>
        {
            e.ToTable("tickets");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Code).HasMaxLength(48);
            e.HasIndex(x => x.Code).IsUnique();
            e.HasIndex(x => x.OrderId);
            e.HasOne(x => x.TicketType).WithMany().HasForeignKey(x => x.TicketTypeId).OnDelete(DeleteBehavior.Restrict);
        });

        model.Entity<OrderEvent>(e =>
        {
            e.ToTable("order_events");
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).UseIdentityAlwaysColumn();
            e.Property(x => x.FromStatus)
                .HasMaxLength(24)
                .HasConversion(
                    v => v.HasValue ? OrderStatusNames.ToDb(v.Value) : null,
                    v => v == null ? null : OrderStatusNames.FromDb(v));
            e.Property(x => x.ToStatus)
                .HasMaxLength(24)
                .HasConversion(v => OrderStatusNames.ToDb(v), v => OrderStatusNames.FromDb(v));
            e.Property(x => x.Actor).HasMaxLength(64);
            e.Property(x => x.Note).HasMaxLength(256);
            e.HasIndex(x => new { x.OrderId, x.At });
            e.HasOne<Order>().WithMany().HasForeignKey(x => x.OrderId).OnDelete(DeleteBehavior.Restrict);
        });

        model.Entity<AdminUser>(e =>
        {
            e.ToTable("admin_users", t => t.HasCheckConstraint("ck_admin_users_failed_attempts", "failed_attempts >= 0"));
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Email).HasMaxLength(254);
            e.HasIndex(x => x.Email).IsUnique();
        });
    }
}
