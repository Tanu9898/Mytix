import { z } from "zod";

export const applyOrganiserSchema = {
  body: z.object({
    businessName: z.string().min(2).max(255),
    abn: z.string().max(32).optional(),
    contactEmail: z.string().email(),
    contactPhone: z.string().max(32).optional(),
    payoutDetails: z.object({
      accountName: z.string(),
      bsb: z.string(),
      accountNumber: z.string()
    }).optional()
  })
};

export const createEventSchema = {
  body: z.object({
    title: z.string().min(3).max(255),
    description: z.string().min(10),
    venueId: z.string().uuid("A valid venue UUID is required."),
    category: z.string().default("Concert"),
    seatingType: z.enum(["GENERAL", "RESERVED"]).default("GENERAL").optional(),
    seatingConfig: z.any().optional(),
    posterPath: z.string().max(512).optional(),
    startsAt: z.string().datetime(),
    doorsOpenAt: z.string().datetime().optional(),
    artists: z.array(z.object({
      artistId: z.string().uuid(),
      isHeadline: z.boolean().default(true)
    })).optional(),
    ticketTypes: z.array(z.object({
      name: z.string().min(1).max(128),
      priceCents: z.number().int().min(0),
      quantity: z.number().int().min(1),
      saleStartsAt: z.string().datetime().optional(),
      saleEndsAt: z.string().datetime().optional(),
      minPerOrder: z.number().int().min(1).default(1),
      maxPerOrder: z.number().int().min(1).default(10)
    })).min(1, "At least one ticket type must be defined.")
  })
};

export const updateEventSchema = {
  body: z.object({
    title: z.string().min(3).max(255).optional(),
    description: z.string().min(10).optional(),
    venueId: z.string().uuid().optional(),
    category: z.string().optional(),
    seatingType: z.enum(["GENERAL", "RESERVED"]).optional(),
    seatingConfig: z.any().optional(),
    posterPath: z.string().max(512).optional(),
    // CANCELLED is not allowed here: cancelling must go through POST /events/:id/cancel so buyers are refunded.
    status: z.enum(["DRAFT", "SUBMITTED", "PUBLISHED", "POSTPONED", "COMPLETED"], {
      errorMap: () => ({ message: "Use the Cancel event option to cancel an event." })
    }).optional(),
    startsAt: z.string().datetime().optional(),
    doorsOpenAt: z.string().datetime().optional(),
    ticketTypes: z.array(z.object({
      id: z.string().uuid().optional(),
      name: z.string().min(1).max(128),
      priceCents: z.number().int().min(0),
      quantity: z.number().int().min(1),
      saleStartsAt: z.string().datetime().optional(),
      saleEndsAt: z.string().datetime().optional(),
      minPerOrder: z.number().int().min(1).default(1),
      maxPerOrder: z.number().int().min(1).default(10)
    })).optional()
  })
};

export const listOrganiserEventsQuerySchema = {
  query: z.object({
    cursor: z.string().uuid("Cursor must be a valid UUID.").optional(),
    limit: z.coerce.number().min(1).max(100).default(20)
  })
};

export const issueComplimentaryTicketsSchema = {
  body: z.object({
    ticketTypeId: z.string().uuid("A valid ticket tier UUID is required."),
    attendeeName: z.string().min(1, "Attendee name is required.").max(255),
    attendeeEmail: z.string().email("Valid attendee email is required."),
    quantity: z.number().int().min(1).max(50).default(1),
    notes: z.string().max(255).optional()
  })
};

export const cancelEventSchema = {
  params: z.object({
    id: z.string().uuid("Invalid event ID format.")
  }),
  body: z.object({
    reason: z.string().trim().min(10, "Tell your customers why the event is cancelled (at least 10 characters).").max(255)
  })
};
