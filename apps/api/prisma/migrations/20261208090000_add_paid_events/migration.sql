-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'EVENT_HOLD_EXPIRED';

-- CreateEnum
CREATE TYPE "RsvpPaymentStatus" AS ENUM ('NOT_REQUIRED', 'PENDING', 'PAID', 'EXPIRED');

-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "holdDays" INTEGER NOT NULL DEFAULT 7,
ADD COLUMN     "isPaid" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "paymentInstructions" TEXT,
ADD COLUMN     "ticketPrice" DECIMAL(12,2);

-- AlterTable
ALTER TABLE "EventRsvp" ADD COLUMN     "amountDue" DECIMAL(12,2),
ADD COLUMN     "holdExpiresAt" TIMESTAMP(3),
ADD COLUMN     "paidAt" TIMESTAMP(3),
ADD COLUMN     "paymentMethod" "PaymentMethod",
ADD COLUMN     "paymentStatus" "RsvpPaymentStatus" NOT NULL DEFAULT 'NOT_REQUIRED';

-- CreateIndex
CREATE INDEX "EventRsvp_paymentStatus_holdExpiresAt_idx" ON "EventRsvp"("paymentStatus", "holdExpiresAt");
