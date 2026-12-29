ALTER TABLE "products" ADD COLUMN "image_url" text;--> statement-breakpoint
-- Os produtos já cadastrados usam a ilustração que tem o nome do próprio slug.
UPDATE "products" SET "image_url" = '/produtos/' || "slug" || '.svg';--> statement-breakpoint
ALTER TABLE "products" ALTER COLUMN "image_url" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "products" DROP COLUMN "emoji";