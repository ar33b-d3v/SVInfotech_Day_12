
const express = require("express");
const router = express.Router();

const {
    scheduleMaintenance,
    getMaintenance,
    getMaintenanceById,
    updateMaintenanceStatus,
    completeMaintenance,
    getMaintenanceHistory,
    getUpcomingMaintenance,
    getOverdueMaintenance
} = require("../controllers/maintenanceController");

const {
    requireAuth,
    allowRoles
} = require("../middleware/authMiddleware");

router.get(
    "/upcoming",
    requireAuth,
    getUpcomingMaintenance
);

router.get(
    "/overdue",
    requireAuth,
    getOverdueMaintenance
);

router.get(
    "/history",
    requireAuth,
    getMaintenanceHistory
);

router.get(
    "/",
    requireAuth,
    getMaintenance
);

router.get(
    "/:id",
    requireAuth,
    getMaintenanceById
);

router.post(
    "/",
    requireAuth,
    allowRoles("admin"),
    scheduleMaintenance
);

router.patch(
    "/:id/status",
    requireAuth,
    allowRoles("admin", "technician"),
    updateMaintenanceStatus
);

router.post(
    "/:id/complete",
    requireAuth,
    allowRoles("admin", "technician"),
    completeMaintenance
);

module.exports = router;
