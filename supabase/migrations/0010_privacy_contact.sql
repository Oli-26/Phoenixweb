-- Contact details for the privacy notice.
--
-- The notice at #/privacy has to name whoever is responsible for the data and
-- give people a way to reach them; keeping that in settings means an owner can
-- correct it without a deploy, and the page cannot quietly drift from reality.

alter table public.app_settings
    add column if not exists privacy_contact text,
    add column if not exists privacy_controller text;
