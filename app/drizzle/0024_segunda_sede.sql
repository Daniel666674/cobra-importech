ALTER TABLE "cash_closes" ADD COLUMN "branch" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "cash_moves" ADD COLUMN "branch" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "branch_info" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "branch" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX "cash_closes_day" ON "cash_closes" USING btree ("day");--> statement-breakpoint
CREATE INDEX "cash_moves_t" ON "cash_moves" USING btree ("t");--> statement-breakpoint
CREATE INDEX "items_branch_status" ON "items" USING btree ("branch","status");--> statement-breakpoint
CREATE INDEX "sales_t" ON "sales" USING btree ("t");--> statement-breakpoint
CREATE INDEX "sales_branch_t" ON "sales" USING btree ("branch","t");