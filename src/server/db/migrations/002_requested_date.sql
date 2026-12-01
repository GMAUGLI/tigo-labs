-- Date the client asked for (public form). The confirmed date stays in delivery_date.
ALTER TABLE customer_order ADD COLUMN requested_date date;
