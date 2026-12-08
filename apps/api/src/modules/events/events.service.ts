import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  Event,
  EventStatus,
  NotificationCategory,
  NotificationType,
  Prisma,
  RsvpAttendanceStatus,
  RsvpPaymentStatus,
} from '@prisma/client';

import { PAYMENT_ACCOUNT } from '../../common/payment-account';
import { PrismaService } from '../../common/prisma.service';
import { CustomersService } from '../customers/customers.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CreateEventDto } from './dto/create-event.dto';
import { CreateRsvpDto } from './dto/create-rsvp.dto';
import { UpdateEventDto } from './dto/update-event.dto';
import { UpdateRsvpDto } from './dto/update-rsvp.dto';

const rsvpInclude = { rsvps: { orderBy: { createdAt: 'desc' as const } } };
const PUBLIC_SITE_ORIGIN = 'https://rerastreat.com.ng';
const BREVO_CONTACTS_URL = 'https://api.brevo.com/v3/contacts';

function formatNaira(amount: unknown): string {
  return `₦${Number(amount).toLocaleString('en-NG')}`;
}

/** Bank details guests pay into: the event's own, else the business account. */
function paymentDetailsFor(event: Pick<Event, 'paymentInstructions'>): string {
  return (
    event.paymentInstructions?.trim() ||
    [
      `Bank: ${PAYMENT_ACCOUNT.bankName}`,
      `Account name: ${PAYMENT_ACCOUNT.accountName}`,
      `Account number: ${PAYMENT_ACCOUNT.accountNumber}`,
    ].join('\n')
  );
}

/**
 * When an unpaid RSVP stops holding its places: holdDays from now, or the
 * start of the event if that comes first.
 */
function holdExpiryFor(event: Pick<Event, 'holdDays' | 'eventDate'>, from = new Date()): Date {
  const expiry = new Date(from.getTime() + event.holdDays * 24 * 60 * 60 * 1000);
  if (event.eventDate && event.eventDate > from && event.eventDate < expiry) {
    return event.eventDate;
  }
  return expiry;
}

function formatHoldExpiry(date: Date): string {
  return date.toLocaleString('en-NG', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Africa/Lagos',
  });
}

/**
 * RSVPs that take up places: not cancelled, and either free, paid, or unpaid
 * but still inside their hold window.
 */
function placeHoldingRsvps(eventId: string): Prisma.EventRsvpWhereInput {
  return {
    eventId,
    attendanceStatus: { not: RsvpAttendanceStatus.CANCELLED },
    OR: [
      { paymentStatus: { in: [RsvpPaymentStatus.NOT_REQUIRED, RsvpPaymentStatus.PAID] } },
      { paymentStatus: RsvpPaymentStatus.PENDING, holdExpiresAt: { gt: new Date() } },
    ],
  };
}

function slugTag(slug: string): string {
  return slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

function interestTag(interest: string): string {
  return `INTEREST_${interest.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
}

function formatEventDate(eventDate: Date | null): string {
  if (!eventDate) return 'TBD';
  return eventDate.toLocaleDateString('en-NG', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'Africa/Lagos',
  });
}

function formatEventTime(eventDate: Date | null): string {
  if (!eventDate) return 'TBD';
  // The server runs on UTC; show the time guests will actually see on the clock.
  return eventDate.toLocaleTimeString('en-NG', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Africa/Lagos',
  });
}

function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || fullName;
}

@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly customersService: CustomersService,
    private readonly notificationsService: NotificationsService,
  ) {}

  async getEvents() {
    const events = await this.prisma.event.findMany({
      include: { _count: { select: { rsvps: true } } },
      orderBy: { createdAt: 'desc' },
    });

    return Promise.all(
      events.map(async (event) => ({
        ...event,
        totalAttending: await this.getTotalAttending(event.id),
      })),
    );
  }

  async getEventById(id: string) {
    const event = await this.prisma.event.findUnique({
      where: { id },
      include: rsvpInclude,
    });

    if (!event) {
      throw new NotFoundException('Event not found');
    }

    return event;
  }

  async createEvent(dto: CreateEventDto) {
    const existing = await this.prisma.event.findUnique({
      where: { slug: dto.slug },
    });
    if (existing) {
      throw new ConflictException('An event with this slug already exists');
    }

    this.assertPaidEventHasPrice(dto.isPaid ?? false, dto.ticketPrice);

    return this.prisma.event.create({
      data: {
        title: dto.title,
        slug: dto.slug,
        description: dto.description,
        bodyText: dto.bodyText,
        eventDate: dto.eventDate ? new Date(dto.eventDate) : undefined,
        location: dto.location,
        capacity: dto.capacity,
        rsvpOpen: dto.rsvpOpen ?? true,
        status: dto.status ?? EventStatus.DRAFT,
        interestOptions: dto.interestOptions ?? [],
        isPaid: dto.isPaid ?? false,
        ticketPrice: dto.ticketPrice,
        paymentInstructions: dto.paymentInstructions,
        holdDays: dto.holdDays,
      },
    });
  }

  private assertPaidEventHasPrice(isPaid: boolean, ticketPrice: unknown) {
    if (isPaid && !(Number(ticketPrice) > 0)) {
      throw new BadRequestException('Set a ticket price for a paid event');
    }
  }

  async updateEvent(id: string, dto: UpdateEventDto) {
    const event = await this.prisma.event.findUnique({ where: { id } });
    if (!event) {
      throw new NotFoundException('Event not found');
    }

    if (dto.slug && dto.slug !== event.slug) {
      const slugOwner = await this.prisma.event.findUnique({
        where: { slug: dto.slug },
      });
      if (slugOwner) {
        throw new ConflictException('An event with this slug already exists');
      }
    }

    this.assertPaidEventHasPrice(
      dto.isPaid ?? event.isPaid,
      dto.ticketPrice !== undefined ? dto.ticketPrice : event.ticketPrice,
    );

    return this.prisma.event.update({
      where: { id },
      data: {
        ...dto,
        eventDate: dto.eventDate ? new Date(dto.eventDate) : undefined,
      },
    });
  }

  async updateRsvp(eventId: string, rsvpId: string, dto: UpdateRsvpDto) {
    const rsvp = await this.prisma.eventRsvp.findUnique({
      where: { id: rsvpId },
      include: { event: true },
    });
    if (!rsvp || rsvp.eventId !== eventId) {
      throw new NotFoundException('RSVP not found');
    }

    const numberAttendingChanged =
      dto.numberAttending !== undefined && dto.numberAttending !== rsvp.numberAttending;

    const data: Prisma.EventRsvpUpdateInput = { ...dto };
    const becamePaid =
      dto.paymentStatus === RsvpPaymentStatus.PAID &&
      rsvp.paymentStatus !== RsvpPaymentStatus.PAID;

    if (becamePaid) {
      data.paidAt = new Date();
      if (rsvp.attendanceStatus === RsvpAttendanceStatus.PENDING && !dto.attendanceStatus) {
        data.attendanceStatus = RsvpAttendanceStatus.CONFIRMED;
      }
    } else if (
      dto.paymentStatus === RsvpPaymentStatus.PENDING &&
      rsvp.paymentStatus !== RsvpPaymentStatus.PENDING
    ) {
      // Re-holding an expired (or wrongly marked) RSVP starts a fresh hold.
      data.holdExpiresAt = holdExpiryFor(rsvp.event);
      data.paidAt = null;
    }

    // Unpaid guests on a paid event owe the ticket price for each guest.
    if (
      numberAttendingChanged &&
      rsvp.event.isPaid &&
      (dto.paymentStatus ?? rsvp.paymentStatus) !== RsvpPaymentStatus.PAID
    ) {
      data.amountDue = Number(rsvp.event.ticketPrice ?? 0) * dto.numberAttending!;
    }

    const updated = await this.prisma.eventRsvp.update({
      where: { id: rsvpId },
      data,
    });

    if (becamePaid) {
      void this.sendPaymentReceived(updated, rsvp.event).catch((error) =>
        this.logger.error('RSVP payment confirmation failed', error as Error),
      );
      await this.notificationsService.notifyAdmin({
        type: NotificationType.PAYMENT_RECEIVED,
        category: NotificationCategory.PAYMENT,
        title: `Event payment confirmed — ${rsvp.event.title}`,
        message: [
          `${rsvp.name} paid ${formatNaira(updated.amountDue)} for ${updated.numberAttending} place(s) at ${rsvp.event.title}.`,
          `Method: ${updated.paymentMethod === 'CASH' ? 'Cash' : 'Bank transfer'}`,
          rsvp.phone ? `Phone: ${rsvp.phone}` : null,
          rsvp.email ? `Email: ${rsvp.email}` : null,
          'The guest has been sent a confirmation.',
        ]
          .filter(Boolean)
          .join('\n'),
      });
    }

    if (dto.attendanceStatus === RsvpAttendanceStatus.ATTENDED && rsvp.email) {
      void this.syncBrevoTags(rsvp.email, rsvp.name, [
        slugTag(`ATTENDED_${rsvp.event.slug}`),
      ]).catch((error) =>
        this.logger.error('Brevo attended-tag sync failed', error as Error),
      );
    }

    if (numberAttendingChanged && rsvp.email) {
      void this.sendRsvpUpdateEmail(
        rsvp.email,
        rsvp.name,
        rsvp.event,
        updated.numberAttending,
      ).catch((error) =>
        this.logger.error('RSVP update email failed', error as Error),
      );
    }

    return updated;
  }

  /**
   * The one published, RSVP-open, not-yet-full event to promote to website
   * visitors as a popup. Prefers the soonest upcoming eventDate; falls back
   * to the most recently published event when dates aren't set.
   */
  async getFeaturedEvent() {
    const candidates = await this.prisma.event.findMany({
      where: { status: EventStatus.PUBLISHED, rsvpOpen: true },
    });

    const withAttendance = await Promise.all(
      candidates.map(async (event) => ({
        event,
        totalAttending: event.capacity ? await this.getTotalAttending(event.id) : 0,
      })),
    );

    const open = withAttendance
      .filter(({ event, totalAttending }) => !event.capacity || totalAttending < event.capacity)
      .map(({ event }) => event);

    if (open.length === 0) {
      return null;
    }

    open.sort((a, b) => {
      if (a.eventDate && b.eventDate) {
        return a.eventDate.getTime() - b.eventDate.getTime();
      }
      if (a.eventDate) return -1;
      if (b.eventDate) return 1;
      return b.createdAt.getTime() - a.createdAt.getTime();
    });

    const event = open[0];

    return {
      title: event.title,
      slug: event.slug,
      description: event.description,
      eventDate: event.eventDate,
      location: event.location,
    };
  }

  /** Called when a website visitor dismisses the homepage promo popup for this event ("Maybe later"). */
  async recordDismissal(slug: string) {
    const event = await this.prisma.event.findUnique({ where: { slug } });
    if (!event) {
      throw new NotFoundException('Event not found');
    }

    await this.prisma.event.update({
      where: { slug },
      data: { dismissCount: { increment: 1 } },
    });

    return { success: true };
  }

  /**
   * Places taken: guests on RSVPs that aren't cancelled and are free, paid,
   * or unpaid but still within their hold - the real headcount against capacity.
   */
  private async getTotalAttending(eventId: string): Promise<number> {
    const result = await this.prisma.eventRsvp.aggregate({
      where: placeHoldingRsvps(eventId),
      _sum: { numberAttending: true },
    });
    return result._sum.numberAttending ?? 0;
  }

  async getPublicEvent(slug: string) {
    const event = await this.prisma.event.findUnique({ where: { slug } });

    if (!event || event.status !== EventStatus.PUBLISHED) {
      throw new NotFoundException('Event not found');
    }

    const spotsTaken = await this.getTotalAttending(event.id);

    return {
      title: event.title,
      slug: event.slug,
      description: event.description,
      bodyText: event.bodyText,
      eventDate: event.eventDate,
      location: event.location,
      rsvpOpen: event.rsvpOpen,
      interestOptions: event.interestOptions,
      capacity: event.capacity,
      spotsTaken,
      isPaid: event.isPaid,
      ticketPrice: event.isPaid ? Number(event.ticketPrice) : null,
      holdDays: event.isPaid ? event.holdDays : null,
      paymentDetails: event.isPaid ? paymentDetailsFor(event) : null,
    };
  }

  async createPublicRsvp(slug: string, dto: CreateRsvpDto) {
    const event = await this.prisma.event.findUnique({ where: { slug } });

    if (!event || event.status !== EventStatus.PUBLISHED) {
      throw new NotFoundException('Event not found');
    }

    if (!event.rsvpOpen) {
      throw new ForbiddenException('RSVPs are closed for this event');
    }

    const requestedAttending = dto.numberAttending ?? 1;
    const totalAttending = await this.getTotalAttending(event.id);

    if (event.capacity) {
      const spotsLeft = event.capacity - totalAttending;
      if (spotsLeft <= 0) {
        throw new ForbiddenException('This event is fully booked');
      }
      if (requestedAttending > spotsLeft) {
        throw new ForbiddenException(
          spotsLeft === 1
            ? 'Only 1 spot left for this event'
            : `Only ${spotsLeft} spots left for this event`,
        );
      }
    }

    if (!dto.email && !dto.phone) {
      throw new BadRequestException('Please provide an email or phone number');
    }

    const paid = event.isPaid;
    const amountDue = paid ? Number(event.ticketPrice ?? 0) * requestedAttending : null;
    const holdExpiresAt = paid ? holdExpiryFor(event) : null;

    const rsvp = await this.prisma.eventRsvp.create({
      data: {
        eventId: event.id,
        name: dto.name,
        email: dto.email,
        phone: dto.phone,
        numberAttending: requestedAttending,
        dietaryNote: dto.dietaryNote,
        hearAboutUs: dto.hearAboutUs,
        interests: dto.interests ?? [],
        paymentStatus: paid ? RsvpPaymentStatus.PENDING : RsvpPaymentStatus.NOT_REQUIRED,
        amountDue,
        holdExpiresAt,
      },
    });

    if (dto.email) {
      const tags = [
        slugTag(`EVENT_${event.slug}`),
        ...(dto.interests ?? []).map(interestTag),
      ];
      void this.syncBrevoTags(dto.email, dto.name, tags).catch((error) =>
        this.logger.error('Brevo RSVP-tag sync failed', error as Error),
      );
    }

    if (event.capacity) {
      const preRemaining = event.capacity - totalAttending;
      const postRemaining = event.capacity - (totalAttending + requestedAttending);
      if (preRemaining > 5 && postRemaining <= 5) {
        await this.notificationsService.notifyAdmin({
          type: NotificationType.EVENT_CAPACITY_WARNING,
          category: NotificationCategory.SYSTEM,
          title: `Capacity warning — ${event.title}`,
          message: `${event.title} is nearly full: ${totalAttending + requestedAttending}/${event.capacity} spots taken (${Math.max(postRemaining, 0)} remaining). Increase the capacity if you'd like to accept more RSVPs, or leave it as is to let it fill up.`,
        });
      }
    }

    await this.notificationsService.notifyAdmin({
      type: NotificationType.NEW_EVENT_RSVP,
      category: NotificationCategory.SYSTEM,
      title: `New RSVP — ${event.title}`,
      message: [
        `${dto.name} just RSVP'd to ${event.title}.`,
        `Attending: ${dto.numberAttending ?? 1}`,
        paid
          ? `Payment: ${formatNaira(amountDue)} due by ${formatHoldExpiry(holdExpiresAt!)} (places held until then)`
          : null,
        dto.email ? `Email: ${dto.email}` : null,
        dto.phone ? `Phone: ${dto.phone}` : null,
        dto.dietaryNote ? `Dietary note: ${dto.dietaryNote}` : null,
        dto.interests?.length
          ? `Excited to try: ${dto.interests.join(', ')}`
          : null,
      ]
        .filter(Boolean)
        .join('\n'),
    });

    void this.sendRsvpConfirmation(rsvp, event).catch((error) =>
      this.logger.error('RSVP confirmation failed', error as Error),
    );

    return {
      ...rsvp,
      payment: paid
        ? {
            amountDue,
            holdExpiresAt,
            paymentDetails: paymentDetailsFor(event),
          }
        : null,
    };
  }

  private async sendRsvpConfirmation(
    rsvp: Pick<
      Prisma.EventRsvpGetPayload<object>,
      'id' | 'name' | 'email' | 'phone' | 'amountDue' | 'holdExpiresAt' | 'paymentStatus'
    >,
    event: Event,
  ): Promise<void> {
    const awaitingPayment = rsvp.paymentStatus === RsvpPaymentStatus.PENDING;

    if (awaitingPayment && rsvp.phone) {
      await this.notificationsService.sendSms(
        rsvp.phone,
        `Hi ${firstName(rsvp.name)}, your place at ${event.title} is held until ${formatHoldExpiry(rsvp.holdExpiresAt!)}. ` +
          `Pay ${formatNaira(rsvp.amountDue)} to confirm: ${paymentDetailsFor(event).replace(/\n/g, ', ')}. ` +
          `Use your name as the reference. — Rera's Treat`,
      );
    } else if (!awaitingPayment && rsvp.phone) {
      await this.notificationsService.sendSms(
        rsvp.phone,
        `Hi ${firstName(rsvp.name)}, you're on the list for ${event.title} on ${formatEventDate(event.eventDate)} at ${formatEventTime(event.eventDate)}. See you there! — Rera's Treat`,
      );
    }

    if (!rsvp.email) return;

    const body = awaitingPayment
      ? `Hi ${firstName(rsvp.name)},

Your place at **${event.title}** is held for you. ✨

**Here are the details:**

**Date:** ${formatEventDate(event.eventDate)}
**Time:** ${formatEventTime(event.eventDate)}

**To confirm your place, please pay ${formatNaira(rsvp.amountDue)} by ${formatHoldExpiry(rsvp.holdExpiresAt!)}:**

${paymentDetailsFor(event)}

Please use your name as the payment reference. If we haven't received payment by then, your place will be released to someone else.

We'll confirm as soon as your payment comes in.

**Rera's Treat**`
      : `Hi ${firstName(rsvp.name)},

You're on the list. ✨

We're looking forward to having you at **${event.title}**.

**Here are the details:**

**Date:** ${formatEventDate(event.eventDate)}
**Time:** ${formatEventTime(event.eventDate)}

Consider this your little reminder to leave some room for good food, good conversation and, of course, a little Rera shopping.

We'll see you there.

**Rera's Treat**`;

    await this.notificationsService.sendEmail(
      rsvp.email,
      awaitingPayment
        ? `Your place is held — ${event.title}`
        : `You're on the list — ${event.title}`,
      body,
    );
    await this.prisma.eventRsvp.update({
      where: { id: rsvp.id },
      data: { confirmationSentAt: new Date() },
    });
  }

  private async sendPaymentReceived(
    rsvp: Pick<Prisma.EventRsvpGetPayload<object>, 'name' | 'email' | 'phone' | 'numberAttending'>,
    event: Event,
  ): Promise<void> {
    const guests =
      rsvp.numberAttending === 1 ? 'place is' : `${rsvp.numberAttending} places are`;

    if (rsvp.phone) {
      await this.notificationsService.sendSms(
        rsvp.phone,
        `Hi ${firstName(rsvp.name)}, payment received! Your ${guests} confirmed for ${event.title} on ${formatEventDate(event.eventDate)}. See you there. — Rera's Treat`,
      );
    }

    if (rsvp.email) {
      await this.notificationsService.sendEmail(
        rsvp.email,
        `You're confirmed — ${event.title}`,
        `Hi ${firstName(rsvp.name)},

We've received your payment. Your ${guests} confirmed for **${event.title}**. 🎉

**Date:** ${formatEventDate(event.eventDate)}
**Time:** ${formatEventTime(event.eventDate)}

We'll see you there.

**Rera's Treat**`,
      );
    }
  }

  /**
   * Daily at 10:00 Lagos time: remind unpaid guests whose hold ends in the
   * next 12-36 hours. Each hold falls in exactly one day's window, so every
   * guest gets one reminder, roughly a day before their deadline - no
   * "reminder sent" flag needed. Holds that start inside the window (very
   * short holds) are skipped, since the guest has just been told.
   */
  @Cron('0 10 * * *', { timeZone: 'Africa/Lagos' })
  async sendPaymentReminders(): Promise<void> {
    const now = Date.now();
    const due = await this.prisma.eventRsvp.findMany({
      where: {
        paymentStatus: RsvpPaymentStatus.PENDING,
        attendanceStatus: { not: RsvpAttendanceStatus.CANCELLED },
        holdExpiresAt: {
          gt: new Date(now + 12 * 60 * 60 * 1000),
          lte: new Date(now + 36 * 60 * 60 * 1000),
        },
        createdAt: { lte: new Date(now - 12 * 60 * 60 * 1000) },
      },
      include: { event: true },
    });

    for (const rsvp of due) {
      const deadline = formatHoldExpiry(rsvp.holdExpiresAt!);
      const details = paymentDetailsFor(rsvp.event);
      try {
        if (rsvp.phone) {
          await this.notificationsService.sendSms(
            rsvp.phone,
            `Hi ${firstName(rsvp.name)}, a reminder: your place at ${rsvp.event.title} is held until ${deadline}. ` +
              `Pay ${formatNaira(rsvp.amountDue)} to confirm: ${details.replace(/\n/g, ', ')}. ` +
              `Already paid? WhatsApp 0912 480 0610 and we'll confirm. — Rera's Treat`,
          );
        }
        if (rsvp.email) {
          await this.notificationsService.sendEmail(
            rsvp.email,
            `Reminder: confirm your place — ${rsvp.event.title}`,
            `Hi ${firstName(rsvp.name)},

Just a reminder that your place at **${rsvp.event.title}** is held until **${deadline}**.

**To confirm it, please pay ${formatNaira(rsvp.amountDue)} to:**

${details}

Please use your name as the payment reference. If you've already paid, thank you — we'll confirm shortly.

**Rera's Treat**`,
          );
        }
      } catch (error) {
        this.logger.error(`Payment reminder to ${rsvp.name} failed`, error as Error);
      }
    }

    if (due.length > 0) {
      this.logger.log(`Sent ${due.length} event payment reminder(s).`);
    }
  }

  /**
   * Hourly during opening hours (Lagos time): release unpaid holds whose time
   * is up. Capacity already ignores them once expired; this marks them
   * EXPIRED, tells the guest, and lets the admin know which places came back.
   */
  @Cron('0 8-22 * * *', { timeZone: 'Africa/Lagos' })
  async expireUnpaidHolds(): Promise<void> {
    const expired = await this.prisma.eventRsvp.findMany({
      where: {
        paymentStatus: RsvpPaymentStatus.PENDING,
        holdExpiresAt: { lte: new Date() },
      },
      include: { event: true },
    });
    if (expired.length === 0) return;

    await this.prisma.eventRsvp.updateMany({
      where: { id: { in: expired.map((rsvp) => rsvp.id) } },
      data: { paymentStatus: RsvpPaymentStatus.EXPIRED },
    });

    for (const rsvp of expired) {
      const message = `Hi ${firstName(rsvp.name)}, we didn't receive payment for your place at ${rsvp.event.title}, so it has been released. If you'd still like to come, RSVP again and pay to confirm. — Rera's Treat`;
      if (rsvp.phone) {
        void this.notificationsService.sendSms(rsvp.phone, message).catch(() => undefined);
      } else if (rsvp.email) {
        void this.notificationsService
          .sendEmail(rsvp.email, `Your held place was released — ${rsvp.event.title}`, message)
          .catch(() => undefined);
      }

      await this.notificationsService.notifyAdmin({
        type: NotificationType.EVENT_HOLD_EXPIRED,
        category: NotificationCategory.SYSTEM,
        title: `Unpaid hold released — ${rsvp.event.title}`,
        message: `${rsvp.name}'s ${rsvp.numberAttending} place(s) for ${rsvp.event.title} were released: ${formatNaira(rsvp.amountDue)} wasn't paid by ${formatHoldExpiry(rsvp.holdExpiresAt!)}. If they've paid, mark the RSVP as paid to restore it.`,
      });
    }

    this.logger.log(`Released ${expired.length} unpaid event hold(s).`);
  }

  private async sendRsvpUpdateEmail(
    email: string,
    name: string,
    event: { title: string; eventDate: Date | null },
    numberAttending: number,
  ): Promise<void> {
    const body = `Hi ${firstName(name)},

We've updated your RSVP for **${event.title}**.

**Here are your updated details:**

**Date:** ${formatEventDate(event.eventDate)}
**Time:** ${formatEventTime(event.eventDate)}
**Number Attending:** ${numberAttending}

If anything here doesn't look right, just reply to this email and we'll sort it out.

**Rera's Treat**`;

    await this.notificationsService.sendEmail(
      email,
      `Your RSVP has been updated — ${event.title}`,
      body,
    );
  }

  /**
   * Brevo has no native "tags" concept for contacts - this stores them as a
   * merged, comma-separated custom attribute. Requires a custom text
   * attribute named TAGS to already exist on the Brevo account (Contacts ->
   * Settings -> Contact Attributes); silently no-ops otherwise.
   */
  private async syncBrevoTags(
    email: string,
    name: string,
    newTags: string[],
  ): Promise<void> {
    if (!process.env.BREVO_API_KEY) return;

    const headers = {
      'api-key': process.env.BREVO_API_KEY,
      'Content-Type': 'application/json',
    };

    let existingTags: string[] = [];
    try {
      const existingRes = await fetch(
        `${BREVO_CONTACTS_URL}/${encodeURIComponent(email)}`,
        {
          headers,
        },
      );
      if (existingRes.ok) {
        const existing = await existingRes.json();
        const raw = existing?.attributes?.TAGS;
        if (typeof raw === 'string' && raw.length > 0) {
          existingTags = raw.split(',').map((t: string) => t.trim());
        }
      }
    } catch (error) {
      this.logger.warn(
        `Could not read existing Brevo contact for ${email}: ${error}`,
      );
    }

    const mergedTags = Array.from(new Set([...existingTags, ...newTags]));
    const [firstName, ...rest] = name.split(' ');

    const response = await fetch(BREVO_CONTACTS_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        email,
        updateEnabled: true,
        attributes: {
          FIRSTNAME: firstName,
          LASTNAME: rest.join(' ') || undefined,
          TAGS: mergedTags.join(','),
        },
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Brevo contact sync failed: ${response.status} ${body}`);
    }
  }

  // ---------------------------------------------------------------------
  // Invites
  // ---------------------------------------------------------------------

  async inviteCustomers(eventId: string, phones: string[]) {
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
    });
    if (!event) {
      throw new NotFoundException('Event not found');
    }

    const eventUrl = `${PUBLIC_SITE_ORIGIN}/events/${event.slug}`;
    const allCustomers = await this.customersService.getCustomers();
    const targets = allCustomers.filter((customer) =>
      phones.includes(customer.phone),
    );

    const results = await Promise.all(
      targets.map(async (customer) => {
        const subject = `You're invited: ${event.title}`;
        const body = `Hi ${customer.displayName},\n\n${
          event.description || "We'd love to have you at our next event."
        }\n\nRSVP here: ${eventUrl}\n\nRera's Treat`;

        try {
          if (customer.email) {
            await this.notificationsService.sendEmail(
              customer.email,
              subject,
              body,
            );
          }
          await this.notificationsService.sendSms(customer.phone, body);
          return { phone: customer.phone, success: true };
        } catch (error) {
          this.logger.error(
            `Failed to invite ${customer.phone}`,
            error as Error,
          );
          return { phone: customer.phone, success: false };
        }
      }),
    );

    return {
      invited: results.filter((r) => r.success).length,
      total: results.length,
      results,
    };
  }

  // ---------------------------------------------------------------------
  // Post-event feedback (public, keyed by the RSVP's own unguessable id)
  // ---------------------------------------------------------------------

  async getRsvpForFeedback(rsvpId: string) {
    const rsvp = await this.prisma.eventRsvp.findUnique({
      where: { id: rsvpId },
      include: { event: { select: { title: true } } },
    });

    if (!rsvp) {
      throw new NotFoundException('RSVP not found');
    }

    return {
      name: rsvp.name,
      eventTitle: rsvp.event.title,
      feedback: rsvp.feedback,
      feedbackRating: rsvp.feedbackRating,
    };
  }

  async submitPublicFeedback(
    rsvpId: string,
    feedback?: string,
    feedbackRating?: number,
  ) {
    const rsvp = await this.prisma.eventRsvp.findUnique({
      where: { id: rsvpId },
    });
    if (!rsvp) {
      throw new NotFoundException('RSVP not found');
    }

    return this.prisma.eventRsvp.update({
      where: { id: rsvpId },
      data: { feedback, feedbackRating },
    });
  }

  async sendFeedbackRequests(eventId: string) {
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
    });
    if (!event) {
      throw new NotFoundException('Event not found');
    }

    const attendedRsvps = await this.prisma.eventRsvp.findMany({
      where: {
        eventId,
        attendanceStatus: RsvpAttendanceStatus.ATTENDED,
        feedback: null,
      },
    });

    const results = await Promise.all(
      attendedRsvps.map(async (rsvp) => {
        const feedbackUrl = `${PUBLIC_SITE_ORIGIN}/events/feedback?rsvp=${rsvp.id}`;
        const subject = `How was ${event.title}?`;
        const body = `Hi ${rsvp.name},\n\nThanks for coming to ${event.title}! We'd love to know what you thought:\n\n${feedbackUrl}\n\nRera's Treat`;

        try {
          if (rsvp.email) {
            await this.notificationsService.sendEmail(
              rsvp.email,
              subject,
              body,
            );
          } else if (rsvp.phone) {
            await this.notificationsService.sendSms(rsvp.phone, body);
          }
          return { rsvpId: rsvp.id, success: true };
        } catch (error) {
          this.logger.error(
            `Failed to send feedback request for ${rsvp.id}`,
            error as Error,
          );
          return { rsvpId: rsvp.id, success: false };
        }
      }),
    );

    return {
      sent: results.filter((r) => r.success).length,
      total: results.length,
    };
  }
}
