-- Royal tier (owner, Q83 / D-086; rules are the Q84 default): luxury sedans and SUVs, model year 2021 or newer,
-- each car approved by an admin, driven by drivers with 4.8 stars or more over at least 50 rated rides.
-- Royal is offered only where a zone has an active Royal fare rule (set in admin, Q62).
INSERT INTO vehicle_types (code, name, capacity, is_active) VALUES ('ROYAL', 'Royal', 4, true)
ON CONFLICT (code) DO NOTHING;
