CREATE TABLE maintenance_history (
    id INT AUTO_INCREMENT PRIMARY KEY,
    maintenance_id INT UNSIGNED NOT NULL,
    asset_id INT UNSIGNED NOT NULL,
    technician_id INT UNSIGNED DEFAULT NULL,
    service_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    service_notes TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT fk_history_maintenance
        FOREIGN KEY (maintenance_id)
        REFERENCES maintenance(id),

    CONSTRAINT fk_history_asset
        FOREIGN KEY (asset_id)
        REFERENCES assets(id),

    CONSTRAINT fk_history_technician
        FOREIGN KEY (technician_id)
        REFERENCES users(id),

    UNIQUE KEY uq_history_maintenance (maintenance_id),
    INDEX idx_history_asset (asset_id),
    INDEX idx_history_date (service_date)
) ENGINE=InnoDB;