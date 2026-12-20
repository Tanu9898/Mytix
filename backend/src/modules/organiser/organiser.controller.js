import { asyncHandler } from "../../utils/asyncHandler.js";
import * as organiserService from "./organiser.service.js";
import { cancelEventAndRefundOrders } from "../admin/refund.service.js";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../utils/errors.js";

export const apply = asyncHandler(async (req, res) => {
  const organiser = await organiserService.applyForOrganiser(req.user.id, req.body);
  res.status(201).json(organiser);
});

export const createEvent = asyncHandler(async (req, res) => {
  const event = await organiserService.createEvent(req.user.id, req.body);
  res.status(201).json(event);
});

export const updateEvent = asyncHandler(async (req, res) => {
  const event = await organiserService.updateEvent(req.user.id, req.params.id, req.body);
  res.status(200).json(event);
});

export const getEvents = asyncHandler(async (req, res) => {
  const events = await organiserService.listOrganiserEvents(req.user.id, req.query);
  res.status(200).json(events);
});

export const getEvent = asyncHandler(async (req, res) => {
  const event = await organiserService.getOrganiserEvent(req.user.id, req.params.id);
  res.status(200).json({ data: event });
});

export const deleteEvent = asyncHandler(async (req, res) => {
  await organiserService.deleteEvent(req.user.id, req.params.id, req.user?.role);
  res.status(200).json({ success: true, message: "Event deleted successfully." });
});

export const getSalesStats = asyncHandler(async (req, res) => {
  const stats = await organiserService.getEventSalesStats(req.params.id);
  res.status(200).json(stats);
});

export const exportAttendees = asyncHandler(async (req, res) => {
  const result = await organiserService.exportEventAttendeesCsv(req.params.id);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="attendees-${result.slug}.csv"`);
  res.status(200).send(result.csv);
});

export const issueComplimentary = asyncHandler(async (req, res) => {
  const result = await organiserService.issueComplimentaryTickets(req.user.id, req.params.id, req.body);
  res.status(201).json({
    success: true,
    data: result
  });
});

export const createVenue = asyncHandler(async (req, res) => {
  const venue = await organiserService.createVenue(req.body);
  res.status(201).json(venue);
});

export const getOrders = asyncHandler(async (req, res) => {
  const orders = await organiserService.listOrganiserOrders(req.user.id, req.query);
  res.status(200).json(orders);
});

export const updateVenue = asyncHandler(async (req, res) => {
  const venue = await organiserService.updateVenue(req.params.id, req.body);
  res.status(200).json(venue);
});

export const deleteVenue = asyncHandler(async (req, res) => {
  const result = await organiserService.deleteVenue(req.params.id);
  res.status(200).json(result);
});

// Staff Management Handlers
export const listStaff = asyncHandler(async (req, res) => {
  const staff = await organiserService.listOrganiserStaff(req.user.id, req.user.role);
  res.status(200).json({ success: true, data: staff });
});

export const createStaff = asyncHandler(async (req, res) => {
  const staff = await organiserService.createOrganiserStaff(req.user.id, req.user.role, req.body);
  res.status(201).json({ success: true, data: staff });
});

export const updateStaffPassword = asyncHandler(async (req, res) => {
  const result = await organiserService.updateStaffPassword(
    req.user.id,
    req.user.role,
    req.params.id,
    req.body.password
  );
  res.status(200).json(result);
});

export const toggleStaffStatus = asyncHandler(async (req, res) => {
  const result = await organiserService.toggleStaffStatus(
    req.user.id,
    req.user.role,
    req.params.id,
    req.body.isActive
  );
  res.status(200).json(result);
});

export const deleteStaff = asyncHandler(async (req, res) => {
  const result = await organiserService.deleteOrganiserStaff(
    req.user.id,
    req.user.role,
    req.params.id
  );
  res.status(200).json(result);
});



export const getStats = asyncHandler(async (req, res) => {
  const result = await organiserService.getOrganiserStats(req.user.id);
  res.status(200).json({
    success: true,
    data: result
  });
});

export const getCancellationPreview = asyncHandler(async (req, res) => {
  const preview = await organiserService.getCancellationPreview(req.params.id);
  res.json({ data: preview });
});

/** Organiser (or admin) cancels the event; every paid order is refunded in full and buyers are emailed. */
export const cancelEvent = asyncHandler(async (req, res) => {
  const event = await prisma.event.findUnique({
    where: { id: req.params.id },
    select: { status: true, startsAt: true }
  });
  if (!event) throw new AppError("NOT_FOUND", 404, "Event not found.");
  if (req.user.role !== "ADMIN" && req.organiser?.status !== "APPROVED") {
    throw new AppError("FORBIDDEN", 403, "Approved organiser account is required to cancel events.");
  }

  // Once a show has happened, only Mytix support can refund it.
  const SHOW_OVER_MS = 12 * 60 * 60 * 1000;
  if (req.user.role !== "ADMIN" && new Date(event.startsAt).getTime() + SHOW_OVER_MS < Date.now()) {
    throw new AppError("CONFLICT", 409, "This event has already taken place. Contact Mytix support for refunds.");
  }

  const result = await cancelEventAndRefundOrders(req.params.id, req.body.reason, req.user.id, { fullRefund: true });
  res.status(result.isBackground ? 202 : 200).json({ data: result });
});
