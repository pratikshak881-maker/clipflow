import express from "express";
import { authenticate } from "../middleware/authenticate.js";
import { HttpError } from "../middleware/errorHandler.js";
import {
  adminActivateSubscription,
  adminSetUserStatus,
  getAccountDashboard,
  getAccountProfile,
  getAdminOverview,
  PLANS,
  selectSubscriptionPlan,
  updateAccountProfile,
} from "../services/accountService.js";

const router = express.Router();
router.use(authenticate);

function userId(req: express.Request) {
  if (!req.authUser) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
  return req.authUser.id;
}

router.get("/account/dashboard", async (req, res, next) => {
  try {
    res.json({ success: true, dashboard: await getAccountDashboard(userId(req)) });
  } catch (error) {
    next(error);
  }
});

router.get("/account/profile", async (req, res, next) => {
  try {
    res.json({ success: true, profile: await getAccountProfile(userId(req)) });
  } catch (error) {
    next(error);
  }
});

router.patch("/account/profile", async (req, res, next) => {
  try {
    res.json({
      success: true,
      profile: await updateAccountProfile(userId(req), req.body),
    });
  } catch (error) {
    next(error);
  }
});

router.get("/account/plans", (_req, res) => {
  res.json({
    success: true,
    paymentEnabled: false,
    plans: Object.entries(PLANS).map(([id, plan]) => ({ id, ...plan })),
  });
});

router.post("/account/subscription", async (req, res, next) => {
  try {
    res.json({
      success: true,
      subscription: await selectSubscriptionPlan(userId(req), req.body?.plan),
      paymentEnabled: false,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/admin/overview", async (req, res, next) => {
  try {
    res.json({ success: true, admin: await getAdminOverview(userId(req)) });
  } catch (error) {
    next(error);
  }
});

router.post("/admin/users/:userId/subscription", async (req, res, next) => {
  try {
    await adminActivateSubscription(
      userId(req),
      req.params.userId,
      req.body?.plan
    );
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

router.patch("/admin/users/:userId/status", async (req, res, next) => {
  try {
    await adminSetUserStatus(userId(req), req.params.userId, req.body?.status);
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

export default router;
