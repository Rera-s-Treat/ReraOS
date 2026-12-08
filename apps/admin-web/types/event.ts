import { PaymentMethod } from './order';

export type EventStatus = 'DRAFT' | 'PUBLISHED' | 'CLOSED' | 'CANCELLED' | 'COMPLETED';

export type RsvpAttendanceStatus = 'PENDING' | 'CONFIRMED' | 'ATTENDED' | 'NO_SHOW' | 'CANCELLED';

export type RsvpPaymentStatus = 'NOT_REQUIRED' | 'PENDING' | 'PAID' | 'EXPIRED';

export interface EventRsvp {
  id: string;
  eventId: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  numberAttending: number;
  dietaryNote?: string | null;
  hearAboutUs?: string | null;
  interests: string[];
  attendanceStatus: RsvpAttendanceStatus;
  paymentStatus: RsvpPaymentStatus;
  amountDue?: string | null;
  holdExpiresAt?: string | null;
  paidAt?: string | null;
  paymentMethod?: PaymentMethod | null;
  feedback?: string | null;
  feedbackRating?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface RerraEvent {
  id: string;
  title: string;
  slug: string;
  description?: string | null;
  bodyText?: string | null;
  eventDate?: string | null;
  location?: string | null;
  capacity?: number | null;
  rsvpOpen: boolean;
  status: EventStatus;
  interestOptions: string[];
  dismissCount: number;
  isPaid: boolean;
  ticketPrice?: string | null;
  paymentInstructions?: string | null;
  holdDays: number;
  createdAt: string;
  updatedAt: string;
  _count?: { rsvps: number };
  totalAttending?: number;
  rsvps?: EventRsvp[];
}

export interface CreateEventPayload {
  title: string;
  slug: string;
  description?: string;
  bodyText?: string;
  eventDate?: string;
  location?: string;
  capacity?: number;
  rsvpOpen?: boolean;
  status?: EventStatus;
  interestOptions?: string[];
  isPaid?: boolean;
  ticketPrice?: number;
  paymentInstructions?: string;
  holdDays?: number;
}

export type UpdateEventPayload = Partial<CreateEventPayload>;

export interface UpdateRsvpPayload {
  attendanceStatus?: RsvpAttendanceStatus;
  paymentStatus?: RsvpPaymentStatus;
  paymentMethod?: PaymentMethod;
  numberAttending?: number;
  feedback?: string;
  feedbackRating?: number;
}
