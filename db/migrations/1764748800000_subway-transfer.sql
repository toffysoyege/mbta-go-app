-- PLAN 4.3b: the free subway-to-subway transfer, verified on mbta.com on
-- 2026-11-28 (https://www.mbta.com/fares/transfers, "Subway to Subway"):
-- "With a CharlieCard, CharlieTicket, or contactless payment method,
-- "unlimited" free transfers to subway within two hours of the first tap",
-- and "No free or discounted transfers with cash". The page says this is a
-- pilot "Starting September 1, 2026"; re-check it with the other seeds (the
-- 90-day Verified window turns it Estimated after 2027-02-26).
--
-- The subway fares page says transfers are not available with stored-value
-- CharlieTickets, so the note names only CharlieCard and contactless.
-- fare_transfer_condition holds what the rider must do for the rule to apply,
-- shown with the trip's fare.

-- Up Migration

ALTER TABLE public.fare_transfer_rules ADD COLUMN fare_transfer_condition text;

INSERT INTO public.fare_transfer_rules VALUES
  ('subway_to_subway', 'rapid_transit', 'rapid_transit', 120, 0.00,
   'https://www.mbta.com/fares/transfers', '2026-11-28',
   'Free subway transfer with a CharlieCard or contactless payment, within 2 hours of the first tap. Not with cash.');

-- Down Migration

DELETE FROM public.fare_transfer_rules WHERE fare_transfer_id = 'subway_to_subway';
ALTER TABLE public.fare_transfer_rules DROP COLUMN fare_transfer_condition;
