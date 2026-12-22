-- Clerk is the sign-in provider. A local user is linked to its Clerk user by this id.
ALTER TABLE "users" ADD COLUMN "clerk_user_id" TEXT;
CREATE UNIQUE INDEX "users_clerk_user_id_key" ON "users"("clerk_user_id");
