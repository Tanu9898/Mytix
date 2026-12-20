import { Router } from "express";
import * as organiserController from "./organiser.controller.js";
import { authenticate } from "../../middleware/authenticate.js";
import { authorize } from "../../middleware/authorize.js";
import { validate } from "../../middleware/validate.js";
import { checkEventOwnership } from "../../middleware/ownership.js";
import {
  createEventSchema,
  updateEventSchema,
  listOrganiserEventsQuerySchema,
  issueComplimentaryTicketsSchema,
  cancelEventSchema
} from "./organiser.schema.js";

const router = Router();

router.use(authenticate);

// Organiser Dashboard Routes (Must have ORGANISER or ADMIN role)
// Note: Organiser accounts are provisioned exclusively by the platform Admin.
router.post("/events", authorize("ORGANISER", "ADMIN"), validate(createEventSchema), organiserController.createEvent);
router.patch("/events/:id", authorize("ORGANISER", "ADMIN"), checkEventOwnership, validate(updateEventSchema), organiserController.updateEvent);
router.get("/events", authorize("ORGANISER", "ADMIN"), validate(listOrganiserEventsQuerySchema), organiserController.getEvents);
router.get("/events/:id", authorize("ORGANISER", "ADMIN"), checkEventOwnership, organiserController.getEvent);
router.delete("/events/:id", authorize("ORGANISER", "ADMIN"), checkEventOwnership, organiserController.deleteEvent);
router.get("/events/:id/cancel-preview", authorize("ORGANISER", "ADMIN"), checkEventOwnership, organiserController.getCancellationPreview);
router.post("/events/:id/cancel", authorize("ORGANISER", "ADMIN"), checkEventOwnership, validate(cancelEventSchema), organiserController.cancelEvent);
router.get("/events/:id/sales", authorize("ORGANISER", "ADMIN"), checkEventOwnership, organiserController.getSalesStats);
router.get("/events/:id/attendees/export", authorize("ORGANISER", "ADMIN"), checkEventOwnership, organiserController.exportAttendees);
router.post("/events/:id/complimentary-tickets", authorize("ORGANISER", "ADMIN"), checkEventOwnership, validate(issueComplimentaryTicketsSchema), organiserController.issueComplimentary);

router.get("/stats", authorize("ORGANISER", "ADMIN"), organiserController.getStats);

// Orders
router.get("/orders", authorize("ORGANISER", "ADMIN"), organiserController.getOrders);

// Venues
router.post("/venues", authorize("ORGANISER", "ADMIN"), organiserController.createVenue);
router.patch("/venues/:id", authorize("ORGANISER", "ADMIN"), organiserController.updateVenue);
router.delete("/venues/:id", authorize("ORGANISER", "ADMIN"), organiserController.deleteVenue);

// Gate Staff Management (Strictly Organiser Isolated)
router.get("/staff", authorize("ORGANISER", "ADMIN"), organiserController.listStaff);
router.post("/staff", authorize("ORGANISER", "ADMIN"), organiserController.createStaff);
router.patch("/staff/:id/password", authorize("ORGANISER", "ADMIN"), organiserController.updateStaffPassword);
router.patch("/staff/:id/status", authorize("ORGANISER", "ADMIN"), organiserController.toggleStaffStatus);
router.delete("/staff/:id", authorize("ORGANISER", "ADMIN"), organiserController.deleteStaff);

export default router;
