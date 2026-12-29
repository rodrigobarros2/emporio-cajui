ALTER TABLE "payments" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
-- Cobranças que já existiam recebem a validade padrão, contada da criação.
UPDATE "payments" SET "expires_at" = "created_at" + interval '30 minutes';--> statement-breakpoint
ALTER TABLE "payments" ALTER COLUMN "expires_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_expires_after_creation" CHECK ("payments"."expires_at" > "payments"."created_at");