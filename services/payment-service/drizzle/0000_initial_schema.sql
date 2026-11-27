CREATE TABLE "idempotency_keys" (
	"client_id" varchar(64) NOT NULL,
	"key" varchar(128) NOT NULL,
	"request_hash" char(64) NOT NULL,
	"payment_id" uuid NOT NULL,
	"status" varchar(16) NOT NULL,
	"response_status" integer,
	"response_body" jsonb,
	"locked_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "pk_idempotency_keys" PRIMARY KEY("client_id","key"),
	CONSTRAINT "ck_idempotency_status" CHECK ("idempotency_keys"."status" IN ('IN_PROGRESS', 'COMPLETED')),
	CONSTRAINT "ck_idempotency_completed_has_response" CHECK ("idempotency_keys"."status" <> 'COMPLETED' OR ("idempotency_keys"."response_status" IS NOT NULL AND "idempotency_keys"."response_body" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payment_id" uuid NOT NULL,
	"topic" varchar(64) NOT NULL,
	"payload" jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"locked_until" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"dead_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ck_outbox_topic" CHECK ("outbox"."topic" IN ('ledger.post_entry', 'ticket.confirm_order')),
	CONSTRAINT "ck_outbox_attempts" CHECK ("outbox"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payment_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payment_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"payment_id" uuid NOT NULL,
	"from_status" varchar(16),
	"to_status" varchar(16) NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"note" varchar(256)
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"order_number" varchar(32) NOT NULL,
	"method" varchar(32) NOT NULL,
	"status" varchar(16) NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"transaction_id" uuid,
	"payment_reference" varchar(32),
	"details" jsonb NOT NULL,
	"line_items" jsonb NOT NULL,
	"settles_at" timestamp with time zone,
	"succeeded_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ck_payments_status" CHECK ("payments"."status" IN ('PENDING', 'SUCCEEDED')),
	CONSTRAINT "ck_payments_amount_positive" CHECK ("payments"."amount_minor" > 0),
	CONSTRAINT "ck_payments_currency" CHECK ("payments"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "ck_payments_succeeded_has_ids" CHECK ("payments"."status" <> 'SUCCEEDED' OR ("payments"."transaction_id" IS NOT NULL AND "payments"."payment_reference" IS NOT NULL AND "payments"."succeeded_at" IS NOT NULL)),
	CONSTRAINT "ck_payments_pending_has_settle_time" CHECK ("payments"."status" <> 'PENDING' OR "payments"."settles_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_outbox_payment_topic" ON "outbox" USING btree ("payment_id","topic");--> statement-breakpoint
CREATE INDEX "ix_outbox_due" ON "outbox" USING btree ("next_attempt_at") WHERE "outbox"."delivered_at" IS NULL AND "outbox"."dead_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ix_payment_events_payment_id" ON "payment_events" USING btree ("payment_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_payments_order_id" ON "payments" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_payments_transaction_id" ON "payments" USING btree ("transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_payments_payment_reference" ON "payments" USING btree ("payment_reference");--> statement-breakpoint
CREATE INDEX "ix_payments_pending_settles_at" ON "payments" USING btree ("settles_at") WHERE "payments"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "ix_payments_created_at" ON "payments" USING btree ("created_at");