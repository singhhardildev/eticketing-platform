using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;

#nullable disable

#pragma warning disable CA1814 // Prefer jagged arrays over multidimensional

namespace TicketService.Data.Migrations;

/// <inheritdoc />
public partial class InitialSchema : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "admin_users",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                email = table.Column<string>(type: "character varying(254)", maxLength: 254, nullable: false),
                password_hash = table.Column<string>(type: "text", nullable: false),
                failed_attempts = table.Column<int>(type: "integer", nullable: false),
                locked_until = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_admin_users", x => x.id);
                table.CheckConstraint("ck_admin_users_failed_attempts", "failed_attempts >= 0");
            });

        migrationBuilder.CreateTable(
            name: "orders",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                order_number = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                status = table.Column<string>(type: "character varying(24)", maxLength: 24, nullable: false),
                total_minor = table.Column<long>(type: "bigint", nullable: false),
                currency = table.Column<string>(type: "character(3)", fixedLength: true, maxLength: 3, nullable: false),
                idempotency_key = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: false),
                request_hash = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                payment_id = table.Column<Guid>(type: "uuid", nullable: true),
                transaction_id = table.Column<Guid>(type: "uuid", nullable: true),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                expires_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                paid_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_orders", x => x.id);
                table.CheckConstraint("ck_orders_in_progress_has_payment", "status <> 'PAYMENT_IN_PROGRESS' OR payment_id IS NOT NULL");
                table.CheckConstraint("ck_orders_paid_has_payment", "status <> 'PAID' OR (payment_id IS NOT NULL AND transaction_id IS NOT NULL AND paid_at IS NOT NULL)");
                table.CheckConstraint("ck_orders_status", "status IN ('PENDING_PAYMENT','PAYMENT_IN_PROGRESS','PAID','EXPIRED')");
                table.CheckConstraint("ck_orders_total_positive", "total_minor > 0");
            });

        migrationBuilder.CreateTable(
            name: "ticket_types",
            columns: table => new
            {
                id = table.Column<short>(type: "smallint", nullable: false),
                code = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                name = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                price_minor = table.Column<long>(type: "bigint", nullable: false),
                currency = table.Column<string>(type: "character(3)", fixedLength: true, maxLength: 3, nullable: false),
                quota = table.Column<int>(type: "integer", nullable: false),
                reserved = table.Column<int>(type: "integer", nullable: false),
                sold = table.Column<int>(type: "integer", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_ticket_types", x => x.id);
                table.CheckConstraint("ck_ticket_types_counters_non_negative", "quota >= 0 AND reserved >= 0 AND sold >= 0");
                table.CheckConstraint("ck_ticket_types_currency", "currency ~ '^[A-Z]{3}$'");
                table.CheckConstraint("ck_ticket_types_price_positive", "price_minor > 0");
                table.CheckConstraint("ck_ticket_types_within_quota", "sold + reserved <= quota");
            });

        migrationBuilder.CreateTable(
            name: "order_events",
            columns: table => new
            {
                id = table.Column<long>(type: "bigint", nullable: false)
                    .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityAlwaysColumn),
                order_id = table.Column<Guid>(type: "uuid", nullable: false),
                from_status = table.Column<string>(type: "character varying(24)", maxLength: 24, nullable: true),
                to_status = table.Column<string>(type: "character varying(24)", maxLength: 24, nullable: false),
                at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                actor = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                note = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_order_events", x => x.id);
                table.ForeignKey(
                    name: "fk_order_events_orders_order_id",
                    column: x => x.order_id,
                    principalTable: "orders",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "order_items",
            columns: table => new
            {
                order_id = table.Column<Guid>(type: "uuid", nullable: false),
                ticket_type_id = table.Column<short>(type: "smallint", nullable: false),
                quantity = table.Column<int>(type: "integer", nullable: false),
                unit_price_minor = table.Column<long>(type: "bigint", nullable: false),
                line_total_minor = table.Column<long>(type: "bigint", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_order_items", x => new { x.order_id, x.ticket_type_id });
                table.CheckConstraint("ck_order_items_line_total", "line_total_minor = unit_price_minor * quantity");
                table.CheckConstraint("ck_order_items_price_positive", "unit_price_minor > 0");
                table.CheckConstraint("ck_order_items_quantity", "quantity BETWEEN 1 AND 10");
                table.ForeignKey(
                    name: "fk_order_items_orders_order_id",
                    column: x => x.order_id,
                    principalTable: "orders",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "fk_order_items_ticket_types_ticket_type_id",
                    column: x => x.ticket_type_id,
                    principalTable: "ticket_types",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateTable(
            name: "tickets",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                order_id = table.Column<Guid>(type: "uuid", nullable: false),
                ticket_type_id = table.Column<short>(type: "smallint", nullable: false),
                code = table.Column<string>(type: "character varying(48)", maxLength: 48, nullable: false),
                issued_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_tickets", x => x.id);
                table.ForeignKey(
                    name: "fk_tickets_orders_order_id",
                    column: x => x.order_id,
                    principalTable: "orders",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "fk_tickets_ticket_types_ticket_type_id",
                    column: x => x.ticket_type_id,
                    principalTable: "ticket_types",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.InsertData(
            table: "ticket_types",
            columns: new[] { "id", "code", "currency", "name", "price_minor", "quota", "reserved", "sold" },
            values: new object[,]
            {
                { (short)1, "GOLD", "AED", "Gold", 10000L, 100, 0, 0 },
                { (short)2, "PREMIUM", "AED", "Premium", 20000L, 100, 0, 0 },
                { (short)3, "VIP", "AED", "VIP", 50000L, 100, 0, 0 }
            });

        migrationBuilder.CreateIndex(
            name: "ix_admin_users_email",
            table: "admin_users",
            column: "email",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "ix_order_events_order_id_at",
            table: "order_events",
            columns: new[] { "order_id", "at" });

        migrationBuilder.CreateIndex(
            name: "ix_order_items_ticket_type_id",
            table: "order_items",
            column: "ticket_type_id");

        migrationBuilder.CreateIndex(
            name: "ix_orders_created_at",
            table: "orders",
            column: "created_at");

        migrationBuilder.CreateIndex(
            name: "ix_orders_idempotency_key",
            table: "orders",
            column: "idempotency_key",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "ix_orders_order_number",
            table: "orders",
            column: "order_number",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "ix_orders_payment_id",
            table: "orders",
            column: "payment_id",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "ix_orders_status_expires_at",
            table: "orders",
            columns: new[] { "status", "expires_at" });

        migrationBuilder.CreateIndex(
            name: "ix_ticket_types_code",
            table: "ticket_types",
            column: "code",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "ix_tickets_code",
            table: "tickets",
            column: "code",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "ix_tickets_order_id",
            table: "tickets",
            column: "order_id");

        migrationBuilder.CreateIndex(
            name: "ix_tickets_ticket_type_id",
            table: "tickets",
            column: "ticket_type_id");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(
            name: "admin_users");

        migrationBuilder.DropTable(
            name: "order_events");

        migrationBuilder.DropTable(
            name: "order_items");

        migrationBuilder.DropTable(
            name: "tickets");

        migrationBuilder.DropTable(
            name: "orders");

        migrationBuilder.DropTable(
            name: "ticket_types");
    }
}
