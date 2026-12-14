
const pool = require("../db");

const maintenanceStatuses = [
    "Scheduled",
    "In Progress",
    "Completed",
    "Cancelled"
];

const maintenanceTypes = [
    "Preventive",
    "Corrective"
];

function isValidDate(value) {
    if (
        typeof value !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
        return false;
    }

    const date = new Date(`${value}T00:00:00Z`);

    return (
        !Number.isNaN(date.getTime()) &&
        date.toISOString().slice(0, 10) === value
    );
}

function validId(value) {
    return Number.isSafeInteger(value) && value > 0;
}

exports.scheduleMaintenance = async (req, res, next) => {
    let connection;

    try {
        const {
            asset_id,
            assigned_to = null,
            maintenance_type,
            scheduled_date,
            description
        } = req.body;

        if (
            !validId(asset_id) ||
            (assigned_to !== null && !validId(assigned_to)) ||
            !maintenanceTypes.includes(maintenance_type) ||
            !isValidDate(scheduled_date) ||
            typeof description !== "string" ||
            !description.trim()
        ) {
            return res.status(400).json({
                message: "Invalid or missing maintenance details."
            });
        }

        const schedulerId = req.session.user.id;

        connection = await pool.getConnection();
        await connection.beginTransaction();

        // Confirm that the asset exists and is not archived.
        const [assets] = await connection.execute(
            `SELECT id, status
             FROM assets
             WHERE id = ? AND archived_at IS NULL
             FOR UPDATE`,
            [asset_id]
        );

        if (assets.length === 0) {
            await connection.rollback();

            return res.status(404).json({
                message: "Asset not found or archived."
            });
        }

        // If a technician was supplied, verify their account.
        if (assigned_to !== null) {
            const [technicians] = await connection.execute(
                `SELECT id
                 FROM users
                 WHERE id = ? AND role = 'technician'`,
                [assigned_to]
            );

            if (technicians.length === 0) {
                await connection.rollback();

                return res.status(400).json({
                    message: "Assigned user must be a valid technician."
                });
            }
        }

        const [result] = await connection.execute(
            `INSERT INTO maintenance
             (
                asset_id,
                scheduled_by,
                assigned_to,
                maintenance_type,
                scheduled_date,
                description,
                status
             )
             VALUES (?, ?, ?, ?, ?, ?, 'Scheduled')`,
            [
                asset_id,
                schedulerId,
                assigned_to,
                maintenance_type,
                scheduled_date,
                description.trim()
            ]
        );

        await connection.commit();

        return res.status(201).json({
            message: "Maintenance scheduled successfully.",
            maintenance_id: result.insertId,
            asset_id,
            assigned_to,
            maintenance_type,
            scheduled_date,
            status: "Scheduled"
        });

    } catch (error) {
        if (connection) await connection.rollback();
        next(error);

    } finally {
        if (connection) connection.release();
    }
};

exports.getMaintenance = async (req, res, next) => {
    try {
        const [rows] = await pool.execute(
            `SELECT
                m.id,
                m.asset_id,
                a.asset_tag,
                a.asset_name,
                m.maintenance_type,
                m.scheduled_date,
                m.description,
                m.status,
                m.assigned_to,
                u.full_name AS technician_name,
                m.completion_date,
                m.completion_notes,
                m.created_at
             FROM maintenance m
             JOIN assets a ON m.asset_id = a.id
             LEFT JOIN users u ON m.assigned_to = u.id
             ORDER BY m.scheduled_date DESC, m.id DESC`
        );

        return res.status(200).json({
            count: rows.length,
            maintenance: rows
        });

    } catch (error) {
        next(error);
    }
};

exports.getMaintenanceById = async (req, res, next) => {
    try {
        const id = Number(req.params.id);

        if (!validId(id)) {
            return res.status(400).json({
                message: "Invalid maintenance ID."
            });
        }

        const [rows] = await pool.execute(
            `SELECT
                m.*,
                a.asset_tag,
                a.asset_name,
                u.full_name AS technician_name
             FROM maintenance m
             JOIN assets a ON m.asset_id = a.id
             LEFT JOIN users u ON m.assigned_to = u.id
             WHERE m.id = ?`,
            [id]
        );

        if (rows.length === 0) {
            return res.status(404).json({
                message: "Maintenance record not found."
            });
        }

        return res.status(200).json({
            maintenance: rows[0]
        });

    } catch (error) {
        next(error);
    }
};

exports.updateMaintenanceStatus = async (req, res, next) => {
    let connection;

    try {
        const id = Number(req.params.id);
        const { status } = req.body;

        if (!validId(id)) {
            return res.status(400).json({
                message: "Invalid maintenance ID."
            });
        }

        // Completion must go through the completion endpoint.
        if (
            !["In Progress", "Cancelled"].includes(status)
        ) {
            return res.status(400).json({
                message: "Status must be In Progress or Cancelled. Use the completion endpoint to complete a job."
            });
        }

        connection = await pool.getConnection();
        await connection.beginTransaction();

        const [records] = await connection.execute(
            `SELECT id, asset_id, status
             FROM maintenance
             WHERE id = ?
             FOR UPDATE`,
            [id]
        );

        if (records.length === 0) {
            await connection.rollback();

            return res.status(404).json({
                message: "Maintenance record not found."
            });
        }

        const record = records[0];

        const allowedTransition =
            (record.status === "Scheduled" &&
                ["In Progress", "Cancelled"].includes(status)) ||
            (record.status === "In Progress" &&
                status === "Cancelled");

        if (!allowedTransition) {
            await connection.rollback();

            return res.status(409).json({
                message: `Cannot change status from ${record.status} to ${status}.`
            });
        }

        if (status === "In Progress") {
            const [assets] = await connection.execute(
                `SELECT id, status, archived_at
                 FROM assets
                 WHERE id = ?
                 FOR UPDATE`,
                [record.asset_id]
            );

            if (
                assets.length === 0 ||
                assets[0].archived_at !== null
            ) {
                await connection.rollback();

                return res.status(409).json({
                    message: "The associated asset is unavailable."
                });
            }

            // Do not begin maintenance while the asset is allocated.
            const [activeAllocations] = await connection.execute(
                `SELECT id
                 FROM allocations
                 WHERE asset_id = ? AND status = 'Active'`,
                [record.asset_id]
            );

            if (activeAllocations.length > 0) {
                await connection.rollback();

                return res.status(409).json({
                    message: "Return the asset before starting maintenance."
                });
            }

            if (assets[0].status !== "Available") {
                await connection.rollback();

                return res.status(409).json({
                    message: "Asset must be Available before maintenance starts."
                });
            }

            await connection.execute(
                `UPDATE assets
                 SET status = 'Maintenance'
                 WHERE id = ?`,
                [record.asset_id]
            );
        }

        if (
            status === "Cancelled" &&
            record.status === "In Progress"
        ) {
            await connection.execute(
                `UPDATE assets
                 SET status = 'Available'
                 WHERE id = ? AND status = 'Maintenance'`,
                [record.asset_id]
            );
        }

        await connection.execute(
            `UPDATE maintenance
             SET status = ?
             WHERE id = ?`,
            [status, id]
        );

        await connection.commit();

        return res.status(200).json({
            message: "Maintenance status updated successfully.",
            maintenance_id: id,
            previous_status: record.status,
            status
        });

    } catch (error) {
        if (connection) await connection.rollback();
        next(error);

    } finally {
        if (connection) connection.release();
    }
};

exports.completeMaintenance = async (req, res, next) => {
    let connection;

    try {
        const id = Number(req.params.id);
        const { completion_notes } = req.body;

        if (!validId(id)) {
            return res.status(400).json({
                message: "Invalid maintenance ID."
            });
        }

        if (
            typeof completion_notes !== "string" ||
            !completion_notes.trim()
        ) {
            return res.status(400).json({
                message: "Completion notes are required."
            });
        }

        connection = await pool.getConnection();
        await connection.beginTransaction();

        const [records] = await connection.execute(
            `SELECT id, asset_id, assigned_to, status
             FROM maintenance
             WHERE id = ?
             FOR UPDATE`,
            [id]
        );

        if (records.length === 0) {
            await connection.rollback();

            return res.status(404).json({
                message: "Maintenance record not found."
            });
        }

        const record = records[0];
        const currentUser = req.session.user;

        if (record.status !== "In Progress") {
            await connection.rollback();

            return res.status(409).json({
                message: "Only maintenance currently In Progress can be completed."
            });
        }

        // A technician can complete only their own assigned job.
        if (
            currentUser.role === "technician" &&
            record.assigned_to !== currentUser.id
        ) {
            await connection.rollback();

            return res.status(403).json({
                message: "You are not assigned to this maintenance job."
            });
        }

        const [assets] = await connection.execute(
            `SELECT id, status
             FROM assets
             WHERE id = ?
             FOR UPDATE`,
            [record.asset_id]
        );

        if (
            assets.length === 0 ||
            assets[0].status !== "Maintenance"
        ) {
            await connection.rollback();

            return res.status(409).json({
                message: "Asset status is inconsistent with this maintenance job."
            });
        }

        const [historyResult] = await connection.execute(
            `INSERT INTO maintenance_history
             (
                maintenance_id,
                asset_id,
                technician_id,
                service_date,
                service_notes
             )
             VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?)`,
            [
                id,
                record.asset_id,
                record.assigned_to || currentUser.id,
                completion_notes.trim()
            ]
        );

        await connection.execute(
            `UPDATE maintenance
             SET status = 'Completed',
                 completion_date = CURRENT_TIMESTAMP,
                 completion_notes = ?
             WHERE id = ?`,
            [completion_notes.trim(), id]
        );

        await connection.execute(
            `UPDATE assets
             SET status = 'Available'
             WHERE id = ?`,
            [record.asset_id]
        );

        await connection.commit();

        return res.status(200).json({
            message: "Maintenance completed successfully.",
            maintenance_id: id,
            history_id: historyResult.insertId,
            asset_id: record.asset_id,
            status: "Completed"
        });

    } catch (error) {
        if (connection) await connection.rollback();
        next(error);

    } finally {
        if (connection) connection.release();
    }
};

exports.getMaintenanceHistory = async (req, res, next) => {
    try {
        const assetId = req.query.asset_id
            ? Number(req.query.asset_id)
            : null;

        if (assetId !== null && !validId(assetId)) {
            return res.status(400).json({
                message: "Invalid asset_id."
            });
        }

        let sql = `
            SELECT
                h.id AS history_id,
                h.maintenance_id,
                h.asset_id,
                a.asset_tag,
                a.asset_name,
                h.technician_id,
                u.full_name AS technician_name,
                h.service_date,
                h.service_notes
            FROM maintenance_history h
            JOIN assets a ON h.asset_id = a.id
            LEFT JOIN users u ON h.technician_id = u.id
        `;

        const params = [];

        if (assetId !== null) {
            sql += " WHERE h.asset_id = ?";
            params.push(assetId);
        }

        sql += " ORDER BY h.service_date DESC";

        const [rows] = await pool.execute(sql, params);

        return res.status(200).json({
            count: rows.length,
            history: rows
        });

    } catch (error) {
        next(error);
    }
};

exports.getUpcomingMaintenance = async (req, res, next) => {
    try {
        const days = req.query.days === undefined
            ? 30
            : Number(req.query.days);

        if (!Number.isInteger(days) || days < 0 || days > 365) {
            return res.status(400).json({
                message: "days must be an integer between 0 and 365."
            });
        }

        const [rows] = await pool.execute(
            `SELECT
                m.id,
                m.asset_id,
                a.asset_tag,
                a.asset_name,
                m.maintenance_type,
                m.scheduled_date,
                m.status,
                m.description,
                m.assigned_to,
                u.full_name AS technician_name
             FROM maintenance m
             JOIN assets a ON m.asset_id = a.id
             LEFT JOIN users u ON m.assigned_to = u.id
             WHERE m.status = 'Scheduled'
               AND m.scheduled_date >= CURRENT_DATE()
               AND m.scheduled_date <= DATE_ADD(
                    CURRENT_DATE(),
                    INTERVAL ? DAY
               )
             ORDER BY m.scheduled_date ASC`,
            [days]
        );

        return res.status(200).json({
            count: rows.length,
            maintenance: rows
        });

    } catch (error) {
        next(error);
    }
};

exports.getOverdueMaintenance = async (req, res, next) => {
    try {
        const [rows] = await pool.execute(
            `SELECT
                m.id,
                m.asset_id,
                a.asset_tag,
                a.asset_name,
                m.maintenance_type,
                m.scheduled_date,
                m.status,
                m.description,
                m.assigned_to,
                u.full_name AS technician_name,
                DATEDIFF(CURRENT_DATE(), m.scheduled_date)
                    AS days_overdue
             FROM maintenance m
             JOIN assets a ON m.asset_id = a.id
             LEFT JOIN users u ON m.assigned_to = u.id
             WHERE m.status IN ('Scheduled', 'In Progress')
               AND m.scheduled_date < CURRENT_DATE()
             ORDER BY m.scheduled_date ASC`
        );

        return res.status(200).json({
            count: rows.length,
            maintenance: rows
        });

    } catch (error) {
        next(error);
    }
};
