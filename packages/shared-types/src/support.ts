/** PDF table 18: open → in progress → resolved. */
export const TICKET_STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export interface TicketMessage {
  id: string;
  /** USER = the person who opened the ticket; SUPPORT = a Taskerrr admin (their name is not shown). */
  from: 'USER' | 'SUPPORT';
  body: string;
  createdAt: string;
}

export interface SupportTicket {
  id: string;
  subject: string;
  description: string;
  rideId: string | null;
  status: TicketStatus;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface SupportTicketDetail extends SupportTicket {
  messages: TicketMessage[];
}

export interface SupportTicketPage {
  items: SupportTicket[];
  /** Pass back as `cursor` for the next (older) page; null on the last page. */
  nextCursor: string | null;
}

/** Admin view (APP_PERMISSIONS.md §8: view all, assign, reply, change status). */
export interface AdminSupportTicket extends SupportTicket {
  userId: string;
  assignedAdminId: string | null;
}
